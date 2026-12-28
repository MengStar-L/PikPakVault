package vault

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
)

func TestDAVTwoRoots(t *testing.T) {
	a, call, list := newCinemaTest(t)
	var probes atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != "viewer" || pass != "test-pw" {
			t.Error("missing WebDAV credentials")
			w.WriteHeader(401)
			return
		}
		switch r.Method {
		case "PROPFIND":
			if r.Header.Get("Depth") != "0" || r.URL.Path != "/inspect/番剧/" {
				t.Errorf("directory request %s", r.URL.Path)
			}
			w.WriteHeader(207)
			fmt.Fprint(w, `<D:multistatus xmlns:D="DAV:"><D:response><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response></D:multistatus>`)
		case "HEAD":
			probes.Add(1)
			if r.URL.Path != "/inspect/番剧/晨光/Season 02/第 1 #?%.mkv" || r.URL.RawQuery != "" {
				t.Errorf("bad relative path %s", r.URL)
			}
			w.Header().Set("Content-Length", "17179869184")
			w.Header().Set("Content-Type", "video/x-matroska")
		default:
			t.Errorf("external endpoint used for streaming: %s", r.Method)
			w.WriteHeader(405)
		}
	}))
	defer server.Close()
	if _, e := a.Store.DB.Exec("UPDATE nodes SET name='第 1 #?%.mkv',position=88 WHERE id='one'"); e != nil {
		t.Fatal(e)
	}
	d := davInput{Enabled: true, URL: server.URL + "/inspect/番剧", Direct: "https://home.example.test/disks/media", Username: "viewer", Password: "test-pw"}
	cfg := map[string]any{"kind": "series", "webdav": d}
	root := "cinema/folders/library"
	call("POST", root+"/webdav/test", d, 200)
	call("PUT", root, cfg, 200)
	config := call("GET", root+"/webdav", nil, 200)
	if strings.Contains(config, "password") || strings.Contains(config, d.Password) {
		t.Fatal("password returned")
	}
	var secret string
	if err := a.Store.DB.QueryRow("SELECT secret FROM cinema_webdav").Scan(&secret); err != nil || strings.Contains(secret, d.Password) || strings.Contains(secret, "home.example") {
		t.Fatal("unencrypted configuration")
	}
	if !list().Folders[0].WebDAV || !list().Items[0].WebDAV {
		t.Error("missing WebDAV indicator")
	}
	if raw := call("GET", "cinema", nil, 200); strings.Contains(raw, server.URL) || strings.Contains(raw, "home.example") {
		t.Error("config leaked into library")
	}
	call("GET", "files/one/media?prepare=1", nil, 200)
	call("GET", "files/one/media?webdav=1&account=b", nil, 409)
	call("GET", "files/other/media?webdav=1", nil, 409)
	if probes.Load() != 0 {
		t.Fatal("unexpected probe")
	}
	result := call("GET", "files/one/media?webdav=1&account=a", nil, 200)
	var out struct {
		Options []struct{ URL string }
		File    Node
	}
	if json.Unmarshal([]byte(result), &out) != nil || len(out.Options) != 1 || out.File.Position != 88 || strings.Contains(result, d.Password) || strings.Contains(result, server.URL) {
		t.Fatal(result)
	}
	parsed, e := url.Parse(out.Options[0].URL)
	if e != nil || parsed.Host != "home.example.test" || parsed.Path != "/disks/media/晨光/Season 02/第 1 #?%.mkv" || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.User != nil {
		t.Fatal(parsed, e)
	}
	if probes.Load() != 1 {
		t.Fatal(probes.Load())
	}
	d.Password = ""
	call("POST", root+"/webdav/test", d, 200)
	d.URL = "https://other.example.test/inspect/"
	call("PUT", root, map[string]any{"kind": "movies", "webdav": d}, 400)
	if list().Folders[0].Kind != "series" {
		t.Fatal("partial save")
	}
	call("PUT", root, map[string]any{"kind": "auto"}, 200)
	if !list().Folders[0].WebDAV {
		t.Fatal("existing mapping lost")
	}
	archive := filepath.Join(t.TempDir(), "data.zip")
	if e = a.Store.Backup(archive); e != nil {
		t.Fatal(e)
	}
	src, e := ExtractBackup(archive, t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	defer src.DB.Close()
	dst, _ := testApp(t)
	if e = replaceData(dst.Store, src); e != nil {
		t.Fatal(e)
	}
	if restored, e := dst.readDAV(dst.Store.DB, "library"); e != nil || restored.Password != "test-pw" {
		t.Fatal("credential rewrap", e)
	}
	call("DELETE", root, nil, 200)
	if _, e := a.readDAV(a.Store.DB, "library"); e == nil {
		t.Error("orphan credentials")
	}
}

func TestDAVTransferPlayback(t *testing.T) {
	a, drive, h := playbackFixture(t)
	var mismatch atomic.Bool
	var probes atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "HEAD" || r.URL.Path != "/movie.mp4" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		probes.Add(1)
		w.Header().Set("Content-Length", "10")
		if mismatch.Load() {
			w.Header().Set("Content-Length", "9")
		}
	}))
	defer server.Close()
	d := davInput{Enabled: true, URL: server.URL, Direct: "http://192.168.1.1:5000/"}
	if w := request(t, h, "PUT", "/api/v1/cinema/folders/root", map[string]any{"kind": "movies", "webdav": d}, "test-csrf"); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	j, err := a.Store.NewJob("a", "teldrive_upload", "Movie", JobData{NodeIDs: []string{"movie"}, WaitReason: "disk_space", UploadStage: "download"})
	if err != nil {
		t.Fatal(err)
	}
	get := func(path string, status int) string {
		t.Helper()
		w := request(t, h, "GET", "/api/v1/"+path, nil, "")
		if w.Code != status {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	const local = "files/movie/media?account=a&webdav=1&localOnly=1"
	for _, state := range []string{"running", "waiting", "paused", "failed", "completed"} {
		j.State, j.Progress, j.Message = state, 17, "aria2 下载"
		if err = a.Store.SaveJob(&j, nil); err != nil {
			t.Fatal(err)
		}
		before := probes.Load()
		var lib cinemaResult
		if err = json.Unmarshal([]byte(get("cinema", 200)), &lib); err != nil || len(lib.Items) != 1 || probes.Load() != before {
			t.Fatal("invalid library or unsolicited probe", err)
		}
		transfer := lib.Items[0].Transfer
		if state == "completed" {
			if transfer != nil {
				t.Fatal("finished job still visible")
			}
			break
		}
		if transfer == nil || transfer.Kind != j.Kind || transfer.JobID != j.ID || transfer.State != state || transfer.Progress != 17 || transfer.WaitReason != j.WaitReason || (transfer.Stage == "download") != (state == "running") {
			t.Fatalf("bad transfer: %+v", transfer)
		}
		mismatch.Store(false)
		if !strings.Contains(get(local, 200), d.Direct+"movie.mp4") {
			t.Fatal("local playback unavailable", state)
		}
		mismatch.Store(true)
		get(local, 409)
		get("files/movie/media?account=a&webdav=1", 409)
		get("files/movie/media?account=a", 409)
		get("files/movie/content?proxy=1&account=a", 409)
		if drive.calls["get"] != 0 {
			t.Fatal("attempted unfinished cloud playback")
		}
	}
	get(local, 409)
	if !strings.Contains(get("files/movie/media?account=a&webdav=1", 200), "media.example.test") {
		t.Fatal("normal cloud fallback not restored")
	}
}

func TestDAVUnboundEpisodeDuringBatchRecovery(t *testing.T) {
	a, call, list := newCinemaTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "HEAD" || r.URL.Path != "/晨光/Season 02/01.mkv" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		w.Header().Set("Content-Length", "17179869184")
	}))
	defer server.Close()
	d := davInput{Enabled: true, URL: server.URL, Direct: "http://192.168.1.1:5000/"}
	call("PUT", "cinema/folders/library", map[string]any{"kind": "auto", "webdav": d}, 200)
	j, err := a.Store.NewJob("a", "recover", "batch", JobData{NodeIDs: []string{"show"}, Done: map[string]bool{"two": true}})
	if err != nil {
		t.Fatal(err)
	}
	j.State, j.Progress = "partial", 100
	if err = a.Store.SaveJob(&j, nil); err != nil {
		t.Fatal(err)
	}
	items := map[string]cinemaVideo{}
	for _, v := range list().Items {
		items[v.ID] = v
	}
	if v := items["one"]; v.RemoteID != "" || v.Transfer == nil || v.Transfer.Kind != "recover" || v.Transfer.Progress != 100 || v.Transfer.State != "partial" {
		t.Fatal("expected partial recovery for the unbound episode", v)
	}
	if items["two"].Transfer != nil || a.checkCloudPlayback("a", "two") != nil || a.checkCloudPlayback("b", "one") != nil {
		t.Fatal("batch blocked a completed item or another account")
	}
	if body := call("GET", "files/one/media?webdav=1&localOnly=1&account=a", nil, 200); !strings.Contains(body, d.Direct) {
		t.Fatal("unbound episode was not playable from WebDAV")
	}
	call("PATCH", "files/one/position", map[string]any{"position": 123, "duration": 600}, 200)
	if n, err := a.Store.Node("one", "a"); err != nil || n.Position != 123 || n.RemoteID != "" {
		t.Fatal("playback changed binding or lost position", n, err)
	}
}

func TestDAVFallback(t *testing.T) {
	for _, tc := range []struct {
		code int
		size string
		typ  string
	}{
		{404, "10", "video/mp4"}, {401, "10", "video/mp4"}, {302, "10", "video/mp4"}, {200, "9", "video/mp4"}, {200, "10", "text/html"}, {200, "", "video/mp4"}, {200, "10", "video/mp4"},
	} {
		t.Run(fmt.Sprint(tc), func(t *testing.T) {
			a, drive, h := playbackFixture(t)
			var hits atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits.Add(1)
				if r.Method != "HEAD" || r.URL.Path != "/movie.mp4" {
					t.Error("wrong external request")
				}
				if tc.size != "" {
					w.Header().Set("Content-Length", tc.size)
				}
				if tc.code == 302 {
					w.Header().Set("Location", "/wrong")
				}
				w.Header().Set("Content-Type", tc.typ)
				w.WriteHeader(tc.code)
			}))
			defer server.Close()
			d := davInput{Enabled: true, URL: server.URL, Direct: "http://192.168.1.55:8080/local/"}
			save := func() {
				w := request(t, h, "PUT", "/api/v1/cinema/folders/root", map[string]any{"kind": "movies", "webdav": d}, "test-csrf")
				if w.Code != 200 {
					t.Fatal(w.Body.String())
				}
			}
			save()
			r := request(t, h, "GET", "/api/v1/files/movie/media?account=a&webdav=1", nil, "")
			hit := tc.code == 200 && tc.size == "10" && tc.typ == "video/mp4"
			if r.Code != 200 || hits.Load() != 1 || strings.Contains(r.Body.String(), d.Direct) != hit || strings.Contains(r.Body.String(), "media.example.test") == hit || (drive.calls["get"] == 0) != hit {
				t.Fatal(r.Code, hits.Load(), drive.calls, r.Body.String())
			}
			cloud := request(t, h, "GET", "/api/v1/files/movie/media?account=a", nil, "")
			if hits.Load() != 1 || !strings.Contains(cloud.Body.String(), "media.example.test") {
				t.Fatal("manual cloud route")
			}
			assets := fstest.MapFS{"index.html": {Data: []byte("html")}, "vault-dav.js": {Data: []byte("// sw")}}
			for _, file := range []string{"/", "/vault-dav.js"} {
				public := httptest.NewRecorder()
				a.Handler(assets).ServeHTTP(public, httptest.NewRequest("GET", file, nil))
				if strings.Contains(public.Header().Get("Content-Security-Policy"), "192.168.1.55") {
					t.Fatal("anonymous HTML leaks the router address")
				}
				header := request(t, a.Handler(assets), "GET", file, nil, "").Header().Get("Content-Security-Policy")
				if !strings.Contains(header, "http://192.168.1.55:8080") || strings.Contains(header, server.URL) {
					t.Fatal("incorrect CSP", header)
				}
			}
			d.Enabled = false
			save()
			request(t, h, "GET", "/api/v1/files/movie/media?account=a&webdav=1", nil, "")
			if hits.Load() != 1 {
				t.Fatal("disabled mapping still used")
			}
			if _, err := a.readDAV(a.Store.DB, "root"); err == nil {
				t.Error("credentials still present")
			}
		})
	}
}

func TestDAVRootValidation(t *testing.T) {
	for _, raw := range []string{"http://public.example:5000/path", "http://203.0.113.7:5000/path", "http://[2001:db8::1]:5000/path"} {
		if got, err := davRoot(raw, false); err != nil || got != raw+"/" {
			t.Errorf("external HTTP %q: got %q, %v", raw, got, err)
		}
		if _, err := davRoot(raw, true); err == nil {
			t.Error("accepted public HTTP for direct playback", raw)
		}
	}
	for _, raw := range []string{"ftp://public.example/path", "http://me:pw@home.test/dav/", "https://me:pw@home.test/dav/", "https://home.test/dav?key=x", "http://169.254.169.254/", "https://home.test/%2e%2e/", "file:///folder", ""} {
		if _, e := davRoot(raw, false); e == nil {
			t.Error("accepted", raw)
		}
	}
	if _, err := davRoot("http://127.0.0.1:9989/media/", false); err != nil {
		t.Fatal("private frp listener", err)
	}
	if _, err := davRoot("", true); err == nil {
		t.Fatal("missing internal playback address")
	}
}

func TestDAVExternalHTTPConfig(t *testing.T) {
	a, call, _ := newCinemaTest(t)
	const root = "cinema/folders/library"
	d := davInput{Enabled: true, URL: "https://frp.example.test:5000", Direct: "http://192.168.1.1:5000", Username: "viewer", Password: "test-pw"}
	save := func(status int) {
		call("PUT", root, map[string]any{"kind": "series", "webdav": d}, status)
	}
	save(200)
	d.URL = "http://frp.example.test:5000"
	d.Password = ""
	// Changing protocol must not silently reuse a saved HTTPS password.
	save(400)
	call("POST", root+"/webdav/test", d, 400)
	d.Password = "new-test-pw"
	save(200)
	config, err := a.readDAV(a.Store.DB, "library")
	if err != nil || config.URL != d.URL+"/" || config.Password != d.Password {
		t.Fatal("external HTTP mapping was not saved correctly", err)
	}
	if got := a.davConnectSources(); got != " "+d.Direct {
		t.Fatalf("unexpected browser playback hosts %q", got)
	}
	f, ok := a.davFile(t.Context(), "one", "a")
	if !ok || !strings.HasPrefix(f.url, d.URL+"/") || !strings.HasPrefix(f.direct, d.Direct+"/") {
		t.Fatal("external HTTP mapping did not resolve the two file paths")
	}
}

func TestDAVWrongSchemeNoDowngrade(t *testing.T) {
	_, call, _ := newCinemaTest(t)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("HTTPS probe retried over HTTP")
	}))
	defer s.Close()
	d := davInput{Enabled: true, URL: "https" + strings.TrimPrefix(s.URL, "http"), Direct: "http://192.168.1.1:5000", Username: "viewer", Password: "test-pw"}
	msg := call("POST", "cinema/folders/library/webdav/test", d, 502)
	if !strings.Contains(msg, "http://") || strings.Contains(msg, d.Password) {
		t.Fatal("unexpected protocol mismatch message", msg)
	}
}
