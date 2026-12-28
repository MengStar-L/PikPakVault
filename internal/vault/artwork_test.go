package vault

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"pikpakvault/internal/pikpak"
)

func TestJellyfinArtworkPriorityAndRevalidation(t *testing.T) {
	a, call, _ := newCinemaTest(t)
	call("PUT", "cinema/folders/library", map[string]any{"kind": "auto", "online": true}, 200)
	v, _, err := a.cinemaItem(t.Context(), "film")
	if err != nil {
		t.Fatal(err)
	}
	fallback, poster := fixtureImage("A"), fixtureImage("B")
	a.thumbs.save(a.coverFile(v.Node), fallback)
	info := filmInfo{Source: "Bangumi", ID: 7, Name: v.Title, Poster: "https://lain.bgm.tv/poster.jpg"}
	if _, err := a.Store.DB.Exec("INSERT INTO cinema_matches(lookup,payload,checked,manual) VALUES (?,?,?,0)", v.lookup(), jsonText(info), now()); err != nil {
		t.Fatal(err)
	}
	a.catalog.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		t.Fatal("unexpected catalog search")
		return nil, errors.New("unexpected search")
	})}
	calls := 0
	a.MediaHTTP = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.String() != info.Poster {
			t.Fatal(r.URL)
		}
		if deadline, ok := r.Context().Deadline(); !ok || time.Until(deadline) > 1500*time.Millisecond {
			t.Fatal("missing fallback time budget")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(poster)), Request: r}, nil
	})}
	requestArt := func(tag string, status int, want []byte) string {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		defer cancel()
		r := httptest.NewRequestWithContext(ctx, "GET", "/", nil)
		r.Header.Set("If-None-Match", tag)
		w := httptest.NewRecorder()
		err := a.jfMedia(w, r, jfSession{account: "a"}, "image", "film")
		if err != nil || w.Code != status || !bytes.Equal(w.Body.Bytes(), want) || w.Header().Get("ETag") == "" || !strings.Contains(w.Header().Get("Cache-Control"), "private") {
			t.Fatal("unexpected art", err, w.Code, w.Body.Len(), w.Header())
		}
		return w.Header().Get("ETag")
	}
	tag := requestArt("", 200, poster)
	// Even a refresh of this exact title/image must not block a cache hit.
	hold := func(locks *cacheLocks, key string) {
		unlock, err := locks.acquire(t.Context(), key)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(unlock)
	}
	hold(&a.catalog.locks, v.lookup())
	hold(&a.thumbs.locks, filepath.Join(a.Store.Dir, "cover-cache", tokenHash("poster:"+info.Poster)+".img"))
	hold(&a.thumbs.locks, a.coverFile(v.Node))
	requestArt("", 200, poster)
	requestArt(tag, 304, nil)
	if _, err := a.Store.DB.Exec("UPDATE cinema_matches SET payload=? WHERE lookup=?", jsonText(map[string]string{"reason": "no match"}), v.lookup()); err != nil {
		t.Fatal(err)
	}
	if requestArt(tag, 200, fallback) == tag || calls != 1 {
		t.Fatal("poster and fallback must not share a validator or repeat network requests", calls)
	}
	call("DELETE", "cinema/folders/library", nil, 200)
	if a.jfMedia(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil), jfSession{account: "a"}, "image", "film") == nil {
		t.Fatal("removed library exposed cached image")
	}
}

func TestArtworkLocks(t *testing.T) {
	var locks cacheLocks
	unlock, err := locks.acquire(t.Context(), "abc")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	other, err := locks.acquire(ctx, "abcd")
	if err != nil {
		t.Fatal("unrelated key blocked", err)
	}
	other()
	wait, stop := context.WithTimeout(ctx, 20*time.Millisecond)
	defer stop()
	if _, err := locks.acquire(wait, "abc"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("same key should wait and honor cancellation", err)
	}
	unlock()
	if _, ok := locks.active.Load("abc"); ok {
		t.Fatal("lock retained after release")
	}
}

type artworkDrive struct{ *fakeDrive }

func (d artworkDrive) Playback(ctx context.Context, id string) (pikpak.File, error) {
	d.calls["playback"]++
	return d.Get(ctx, id)
}

func TestArtworkDoesNotFetchRenditions(t *testing.T) {
	a, drive, h := playbackFixture(t)
	remote := drive.files["r"]
	remote.Thumbnail = "https://media.example.test/thumb"
	drive.files["r"] = remote
	a.Factory = func(Account) (pikpak.Provider, error) { return artworkDrive{drive}, nil }
	a.MediaHTTP = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != remote.Thumbnail {
			t.Fatal("unexpected media request", r.URL)
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"image/png"}}, Body: io.NopCloser(bytes.NewReader(fixtureImage("A"))), Request: r}, nil
	})}
	if w := request(t, h, "GET", "/api/v1/files/movie/thumbnail", nil, ""); w.Code != 200 || drive.calls["get"] != 1 || drive.calls["playback"] != 0 {
		t.Fatal("cover lookup fetched renditions", w.Code, drive.calls)
	}
	if w := request(t, h, "GET", "/api/v1/files/movie/media", nil, ""); w.Code != 200 || drive.calls["playback"] != 1 {
		t.Fatal("thumbnail lookup suppressed playback options", w.Code, drive.calls)
	}
	if _, f, err := a.mediaMetadata(t.Context(), "a", "movie", false, true); err != nil || f.Thumbnail != remote.Thumbnail || drive.calls["get"] != 2 {
		t.Fatal("warm playback lookup not reused", err, drive.calls)
	}
}
