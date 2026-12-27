package vault

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"pikpakvault/internal/pikpak"
)

func playbackFixture(t *testing.T) (*App, *fakeDrive, http.Handler) {
	t.Helper()
	a, f := testApp(t)
	sessionForTest(t, a)
	if err := a.Store.InsertNode(Node{ID: "movie", ParentID: "root", Kind: "file", Name: "movie.mp4", Size: 10, Hash: "movie", Mime: "video/mp4"}); err != nil {
		t.Fatal(err)
	}
	if err := a.Store.Bind("a", "movie", "r", "present", "movie.mp4", "", ""); err != nil {
		t.Fatal(err)
	}
	f.files["r"] = pikpak.File{ID: "r", Kind: "drive#file", Size: 10, Hash: "movie", Phase: "PHASE_TYPE_COMPLETE", WebContentLink: "https://media.example.test/video?sig=secret"}
	return a, f, a.Handler(nil)
}

func TestPlaybackPrepareAndSwitch(t *testing.T) {
	a, f, h := playbackFixture(t)
	get := func(suffix string) *httptest.ResponseRecorder {
		return request(t, h, "GET", "/api/v1/files/movie/"+suffix, nil, "")
	}
	prep := get("media?prepare=1&account=a")
	if prep.Code != 200 || !strings.Contains(prep.Body.String(), "https://media.example.test") || strings.Contains(prep.Body.String(), "secret") {
		t.Fatalf("prepare: %d %s", prep.Code, prep.Body)
	}
	if n, err := a.Store.Node("movie", "a"); err != nil || n.Opened != 0 || n.PlayedAt != 0 {
		t.Fatalf("unexpected history: %+v %v", n, err)
	}
	if _, err := a.Store.DB.Exec("UPDATE nodes SET position=12 WHERE id='movie'"); err != nil {
		t.Fatal(err)
	}
	normal := get("media?account=a")
	var data struct{ File Node }
	if normal.Code != 200 || json.Unmarshal(normal.Body.Bytes(), &data) != nil || data.File.Position != 12 || !strings.Contains(normal.Body.String(), "secret") {
		t.Fatalf("media: %d %s", normal.Code, normal.Body)
	}
	if direct := get("content?proxy=0&account=a"); direct.Code != 302 || direct.Header().Get("Location") != f.files["r"].WebContentLink || f.calls["get"] != 1 {
		t.Fatalf("direct: %d calls=%v", direct.Code, f.calls)
	}
	changeURL := func(url string) {
		file := f.files["r"]
		file.WebContentLink = "https://media.example.test/" + url
		f.files["r"] = file
	}
	changeURL("refreshed")
	if fresh := get("media?refresh=1"); fresh.Code != 200 || !strings.Contains(fresh.Body.String(), "refreshed") || f.calls["get"] != 2 {
		t.Fatalf("refresh: %s %v", fresh.Body, f.calls)
	}
	addAccount(t, a, "b", "user-b")
	if err := a.Store.Bind("b", "movie", "r", "present", "movie.mp4", "", ""); err != nil {
		t.Fatal(err)
	}
	if err := a.Store.Set("active_account", "b"); err != nil {
		t.Fatal(err)
	}
	changeURL("second-account")
	for _, s := range []string{"media?account=a", "content?account=a&proxy=0"} {
		if res := get(s); res.Code != 409 {
			t.Fatalf("old account accepted: %d %s", res.Code, res.Body)
		}
	}
	if res := get("media?account=b"); res.Code != 200 || !strings.Contains(res.Body.String(), "second-account") || f.calls["get"] != 3 {
		t.Fatalf("switch: %s %v", res.Body, f.calls)
	}
	if _, err := a.Store.DB.Exec("UPDATE accounts SET status='blocked' WHERE id='b'"); err != nil {
		t.Fatal(err)
	}
	if res := get("media?account=b"); res.Code == 200 || strings.Contains(res.Body.String(), "second-account") || f.calls["get"] != 3 {
		t.Fatalf("blocked account: %d %s", res.Code, res.Body)
	}
}

func TestPlaybackProxyRefreshAndRange(t *testing.T) {
	a, f, h := playbackFixture(t)
	var count int
	a.MediaHTTP = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		count++
		if r.Header.Get("Range") != "bytes=2-5" {
			t.Error("missing range")
		}
		status := 206
		if count == 1 {
			file := f.files["r"]
			file.WebContentLink = "https://media.example.test/renewed"
			f.files["r"] = file
			status = 403
		} else if r.URL.Path != "/renewed" {
			t.Error("did not reuse renewed link")
		}
		return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"video/mp4"}}, Body: io.NopCloser(strings.NewReader("2345"))}, nil
	})}
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest("GET", "/api/v1/files/movie/content?proxy=1&account=a", nil)
		req.AddCookie(&http.Cookie{Name: "vault_session", Value: "test-session"})
		req.Header.Set("Range", "bytes=2-5")
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != 206 || res.Body.String() != "2345" {
			t.Fatalf("range: %d %s", res.Code, res.Body)
		}
	}
	if f.calls["get"] != 2 || count != 3 {
		t.Fatalf("unexpected requests: metadata %v, proxy %d", f.calls, count)
	}
}

func TestPlaybackLinksConcurrent(t *testing.T) {
	var c playbackLinks
	var calls atomic.Int32
	var wg sync.WaitGroup
	start, release := make(chan struct{}), make(chan struct{})
	key := playbackKey{node: "movie"}
	fetch := func() (pikpak.File, error) {
		if calls.Add(1) == 1 {
			close(start)
		}
		<-release
		return pikpak.File{WebContentLink: "https://cdn.example.test/file"}, nil
	}
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			file, err := c.get(context.Background(), key, false, fetch)
			if err != nil || file.WebContentLink == "" {
				t.Errorf("shared fetch failed: %v", err)
			}
		}()
	}
	<-start
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := c.get(ctx, key, false, fetch); !errors.Is(err, context.Canceled) {
		t.Errorf("waiter: %v", err)
	}
	close(release)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("concurrent requests: %d", calls.Load())
	}
	key.revision++
	_, _ = c.get(context.Background(), key, false, fetch)
	c.clear()
	_, _ = c.get(context.Background(), key, false, fetch)
	if calls.Load() != 3 {
		t.Fatalf("expected revision and clear to invalidate cached links: %d", calls.Load())
	}
}

func TestPlaybackExpiry(t *testing.T) {
	now := time.Unix(1750000000, 0)
	if !playbackExpiry(pikpak.File{}, now).IsZero() {
		t.Error("empty links cached")
	}
	f := pikpak.File{WebContentLink: "https://cdn.example.test/movie"}
	if got := playbackExpiry(f, now).Sub(now); got != 90*time.Second {
		t.Fatalf("cap: %v", got)
	}
	expire := now.Add(61 * time.Second)
	for _, exp := range []int64{expire.Unix(), expire.UnixMilli()} {
		f.WebContentLink = "https://cdn.example.test/movie?Expires=" + strconv.FormatInt(exp, 10)
		if got := playbackExpiry(f, now).Sub(now); got != 41*time.Second {
			t.Fatalf("signed expiry: %v", got)
		}
	}
	f.Medias = []pikpak.Media{{Link: pikpak.Link{URL: "https://cdn.example.test/720", Expire: now.Add(25 * time.Second).Format(time.RFC3339)}}}
	if got := playbackExpiry(f, now).Sub(now); got != 5*time.Second {
		t.Fatalf("variant: %v", got)
	}
}

func TestPlaybackVariantSelection(t *testing.T) {
	_, drive, h := playbackFixture(t)
	f := drive.files["r"]
	if err := json.Unmarshal([]byte(`[{"media_id":"","video":{"width":"1920","height":"1080"},"link":{"url":"https://media.example.test/full"}},{"media_id":"","video":{"width":1280,"height":720},"link":{"url":"https://media.example.test/hd"}}]`), &f.Medias); err != nil {
		t.Fatal(err)
	}
	drive.files["r"] = f
	res := request(t, h, "GET", "/api/v1/files/movie/media", nil, "")
	var body struct {
		Options []struct{ ID, Label, URL string }
	}
	if json.Unmarshal(res.Body.Bytes(), &body) != nil || len(body.Options) != 3 || body.Options[1].Label != "1080P" || body.Options[2].Label != "720P" {
		t.Fatal(res.Body.String())
	}
	for _, o := range body.Options[1:] {
		if o.ID == "" {
			t.Fatal("missing selector")
		}
		direct := request(t, h, "GET", "/api/v1/files/movie/content?media="+o.ID+"&proxy=0", nil, "")
		if direct.Code != 302 || direct.Header().Get("Location") != o.URL || o.URL == f.WebContentLink {
			t.Fatal("wrong rendition", direct.Code)
		}
	}
}
