package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

type cinemaResult struct {
	Metadata map[string]*filmInfo `json:"metadata"`
	Account  string               `json:"account_id"`
	Folders  []cinemaFolder       `json:"folders"`
	Items    []cinemaVideo        `json:"items"`
}

func newCinemaTest(t *testing.T) (*App, func(string, string, any, int) string, func() cinemaResult) {
	t.Helper()
	a, _ := testApp(t)
	sessionForTest(t, a)
	h := a.Handler(nil)
	for _, n := range []Node{
		{ID: "library", ParentID: "root", Name: "影片", Kind: "folder"},
		{ID: "show", ParentID: "library", Name: "晨光", Kind: "folder"},
		{ID: "season", ParentID: "show", Name: "Season 02", Kind: "folder"},
		{ID: "one", ParentID: "season", Name: "01.mkv", Kind: "file", Size: 1 << 34},
		{ID: "two", ParentID: "season", Name: "晨光.S02E02.1080p.WEB-DL.mp4", Kind: "file", Size: 3 << 30},
		{ID: "film", ParentID: "library", Name: "The.River.2024.2160p.mkv", Kind: "file", Size: 2 << 30},
		{ID: "text", ParentID: "library", Name: "file.txt", Kind: "file"},
		{ID: "other", ParentID: "root", Name: "other.mp4", Kind: "file", Mime: "video/mp4"},
	} {
		if err := a.Store.InsertNode(n); err != nil {
			t.Fatal(err)
		}
	}
	call := func(method, path string, body any, code int) string {
		t.Helper()
		w := request(t, h, method, "/api/v1/"+path, body, "test-csrf")
		if w.Code != code {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	list := func() cinemaResult {
		t.Helper()
		var data cinemaResult
		if e := json.Unmarshal([]byte(call("GET", "cinema", nil, 200)), &data); e != nil {
			t.Fatal(e)
		}
		return data
	}
	return a, call, list
}

func TestCinemaFolderMembershipAndHistory(t *testing.T) {
	a, call, list := newCinemaTest(t)
	if len(list().Items) != 0 {
		t.Fatal("no folders configured")
	}
	input := map[string]any{"kind": "auto", "online": false}
	call("PUT", "cinema/folders/one", input, 409)
	call("PUT", "cinema/folders/library", input, 200)
	call("PUT", "cinema/folders/show", input, 409)
	call("PUT", "cinema/folders/root", input, 409)
	call("PUT", "cinema/folders/library", input, 200)
	result := list()
	if len(result.Folders) != 1 || len(result.Items) != 3 {
		t.Fatal(result)
	}
	items := map[string]cinemaVideo{}
	for _, v := range result.Items {
		items[v.ID] = v
	}
	film, first, second := items["film"], items["one"], items["two"]
	if film.Series || film.Title != "The River" || film.Year != "2024" || !first.Series || first.Title != "晨光" || first.Season != 2 || first.Episode != 1 || second.Episode != 2 || first.Group != second.Group || first.Size != 1<<34 {
		t.Fatal(items)
	}
	call("POST", "cinema/match/film", map[string]any{}, 409)
	call("PATCH", "cinema/history/other", map[string]any{"action": "watched"}, 404)
	call("POST", "files/one/played", nil, 200)
	call("PATCH", "files/one/position", map[string]any{"position": 42.5, "duration": 900}, 200)
	call("PATCH", "files/one/position", map[string]any{"position": 43, "duration": -1}, 400)
	call("PATCH", "files/library/position", map[string]any{"position": 2}, 404)
	if _, e := a.Store.DB.Exec("UPDATE nodes SET name='改名' WHERE id='library';UPDATE nodes SET parent_id='library' WHERE id='other'"); e != nil {
		t.Fatal(e)
	}
	addAccount(t, a, "b", "user-b")
	if e := a.Store.Set("active_account", "b"); e != nil {
		t.Fatal(e)
	}
	result = list()
	if len(result.Items) != 4 || result.Folders[0].Path != "/改名" || result.Account != "b" {
		t.Fatal(result)
	}
	for _, v := range result.Items {
		if v.ID == "one" && (v.PlayedAt == 0 || v.Position != 42.5 || v.Duration != 900 || v.Watched || v.State != "unbound") {
			t.Fatal(v)
		}
	}
	call("PATCH", "files/one/position", map[string]any{"position": 900, "ended": true}, 200)
	n, _ := a.Store.Node("one", "b")
	if !n.Watched || n.Position != 0 || n.Duration != 900 || n.PlayedAt == 0 {
		t.Fatal(n)
	}
	call("PATCH", "cinema/history/one", map[string]any{"action": "reset"}, 200)
	n, _ = a.Store.Node("one", "b")
	if n.Watched || n.Position != 0 || n.PlayedAt != 0 || n.Duration != 900 {
		t.Fatal(n)
	}
	call("PATCH", "cinema/history/one", map[string]any{"action": "watched"}, 200)
	if _, e := a.Store.DB.Exec("UPDATE nodes SET trashed=1 WHERE id='library'"); e != nil {
		t.Fatal(e)
	}
	if result = list(); len(result.Items) != 0 || !result.Folders[0].Inactive {
		t.Fatal(result)
	}
	if _, e := a.Store.DB.Exec("UPDATE nodes SET trashed=0 WHERE id='library'"); e != nil {
		t.Fatal(e)
	}
	call("DELETE", "cinema/folders/library", nil, 200)
	if result = list(); len(result.Items) > 0 || len(result.Folders) > 0 {
		t.Fatal(result)
	}
	n, e := a.Store.Node("one", "b")
	if e != nil || !n.Watched || n.Trashed || n.PlayedAt != 0 {
		t.Fatal("removing folder cleared history or manufactured a play", n, e)
	}
	jobs, _ := a.Store.Jobs()
	if len(jobs) != 0 {
		t.Fatal(jobs)
	}
}

func TestCinemaMatchAndCoverFallback(t *testing.T) {
	a, call, list := newCinemaTest(t)
	call("PUT", "cinema/folders/library", map[string]any{"kind": "auto", "online": true}, 200)
	count, cdn := 0, 0
	offline := false
	a.catalog.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		count++
		if offline {
			return nil, errors.New("offline")
		}
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Fatal("private headers forwarded")
		}
		var body string
		if r.URL.Host == "api.bgm.tv" {
			in, _ := io.ReadAll(r.Body)
			if strings.Contains(string(in), "The River") {
				body = `{"data":[{"id":1,"name":"The River","date":"1984-01-01"},{"id":2,"name":"The River","name_cn":"河流","summary":"test","date":"2024-07-23","rating":{"score":8.4},"images":{"common":"https://lain.bgm.tv/poster.jpg"}}]}`
			} else if strings.Contains(string(in), "晨光") {
				body = `{"data":[]}`
			} else {
				t.Fatal(string(in))
			}
			if bytes.Contains(in, []byte("2160p")) || bytes.Contains(in, []byte("library")) {
				t.Fatal(string(in))
			}
		} else if r.URL.Host == "api.tvmaze.com" {
			body = `[{"show":{"id":7,"name":"晨光","summary":"<p>简介</p>","image":{"medium":"https://static.tvmaze.com/a.jpg"}}}]`
		} else {
			t.Fatal(r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}, Request: r}, nil
	})}
	a.MediaHTTP = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		cdn++
		if r.URL.Path != "/cached" {
			t.Fatal(r.URL)
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"image/png"}}, Body: io.NopCloser(bytes.NewReader(fixtureImage("cached"))), Request: r}, nil
	})}
	if err := a.Store.Bind("a", "film", "remote", "present", "", "", "https://cdn.example.test/cached"); err != nil {
		t.Fatal(err)
	}
	thumb := call("GET", "files/film/thumbnail", nil, 200)
	for _, id := range []string{"one", "two", "film", "film"} {
		call("POST", "cinema/match/"+id, map[string]any{}, 200)
	}
	if count != 3 || cdn != 1 {
		t.Fatal("repeated requests", count, cdn)
	}
	result := list()
	if len(result.Metadata) != 2 {
		t.Fatal("expected one set of metadata per title", result.Metadata)
	}
	for _, v := range result.Items {
		info := result.Metadata[v.LookupKey]
		if !v.Matched || info == nil {
			t.Fatal(v)
		}
		if v.ID == "film" && (info.ID != 2 || info.Name != "河流" || info.Score != 8.4 || info.Poster != "https://lain.bgm.tv/poster.jpg") {
			t.Fatal(info)
		}
		if v.ID != "film" && (info.Source != "TVmaze" || info.Summary != "简介") {
			t.Fatal(info)
		}
	}
	search := call("POST", "cinema/match/film", map[string]any{"query": "The River"}, 200)
	if !strings.Contains(search, `"results"`) || !strings.Contains(search, "1984") {
		t.Fatal(search)
	}
	call("POST", "cinema/match/film", map[string]any{"query": "The River", "choose": 1, "source": "Bangumi"}, 200)
	response := call("POST", "cinema/match/film", map[string]any{}, 200)
	if !strings.Contains(response, "1984") {
		t.Fatal(response)
	}
	call("POST", "cinema/match/film", map[string]any{"refresh": true}, 200)
	if safePoster("https://other.test/x") != "" {
		t.Fatal("unrelated origin")
	}
	offline = true
	response = call("POST", "cinema/match/film", map[string]any{"refresh": true}, 200)
	if !strings.Contains(response, "河流") || !strings.Contains(response, `"offline":true`) {
		t.Fatal(response)
	}
	if e := a.Store.State("a", "film", "missing"); e != nil {
		t.Fatal(e)
	}
	if got := call("GET", "files/film/thumbnail?cinema=1&account=a", nil, 200); got != thumb || cdn != 1 {
		t.Fatal("cached thumbnail was not reused")
	}
	call("GET", "files/film/thumbnail?cinema=1&account=b", nil, 409)
	call("PUT", "cinema/folders/library", map[string]any{"kind": "auto", "online": false}, 200)
	if local := list(); len(local.Metadata) != 0 || local.Items[0].LookupKey != "" || !local.Items[0].Matched {
		t.Fatal("disabled folder leaked a cached online result")
	}
	call("DELETE", "cinema/folders/library", nil, 200)
	call("GET", "files/film/thumbnail?cinema=1", nil, 404)
}

func TestCinemaBackupAndV4Upgrade(t *testing.T) {
	a, call, _ := newCinemaTest(t)
	call("PUT", "cinema/folders/library", map[string]any{"kind": "movies", "online": true}, 200)
	call("PATCH", "files/one/position", map[string]any{"position": 37, "duration": 92}, 200)
	if _, err := a.Store.DB.Exec(`INSERT INTO cinema_matches VALUES('test','null',123,1)`); err != nil {
		t.Fatal(err)
	}
	archive := filepath.Join(t.TempDir(), "full.zip")
	if err := a.Store.Backup(archive); err != nil {
		t.Fatal(err)
	}
	src, err := ExtractBackup(archive, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer src.DB.Close()
	dst, _ := testApp(t)
	if err = replaceData(dst.Store, src); err != nil {
		t.Fatal(err)
	}
	n, e := dst.Store.Node("one", "a")
	if e != nil || n.Duration != 92 || n.Position != 37 {
		t.Fatal(n, e)
	}
	var count int
	if err = dst.Store.DB.QueryRow(`SELECT (SELECT COUNT(*) FROM cinema_folders)+(SELECT COUNT(*) FROM cinema_matches)`).Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
	if _, err = a.Store.DB.Exec(`DROP TABLE cinema_matches; DROP TABLE cinema_folders; ALTER TABLE nodes DROP COLUMN watched; ALTER TABLE nodes DROP COLUMN duration; PRAGMA user_version=4`); err != nil {
		t.Fatal(err)
	}
	if err = replaceData(dst.Store, a.Store); err != nil {
		t.Fatal(err)
	}
	if err = dst.Store.DB.QueryRow(`SELECT COUNT(*) FROM cinema_folders`).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	a.Store.DB.Close()
	migrated, err := Open(a.Store.Dir)
	if err != nil {
		t.Fatal(err)
	}
	defer migrated.DB.Close()
	n, e = migrated.Node("one", "a")
	if e != nil || n.Duration != 0 || n.Watched || n.Position != 37 || n.PlayedAt != 0 {
		t.Fatal(n, e)
	}
}

func TestCinemaParseTitles(t *testing.T) {
	parents := map[string]Node{"folder": {ID: "folder", Name: "晨光", ParentID: "root"}}
	for _, tc := range []struct {
		name, title, year string
		episode, season   int
	}{
		{"[Group] 晨光 - 01 [1080p].mkv", "晨光", "", 1, 1},
		{"[Group] 晨光[03][1080p].mkv", "晨光", "", 3, 1},
		{"[Group][晨光][05][1080p].mkv", "晨光", "", 5, 1},
		{"晨光 第2季 第12话.mp4", "晨光", "", 12, 2},
		{"晨光 第12话.mp4", "晨光", "", 12, 1},
		{"晨光.S03E12.1080p.mkv", "晨光", "", 12, 3},
		{"EP05.mkv", "晨光", "", 5, 1},
		{"Movie2 (2024).mp4", "Movie2", "2024", 0, 1},
		{"Movie 2 (2024).mp4", "Movie 2", "2024", 0, 1},
		{"2001 A Space Odyssey (1968).mkv", "2001 A Space Odyssey", "1968", 0, 1},
	} {
		v := cinemaEntry(Node{Name: tc.name, ParentID: "folder"}, cinemaFolder{ID: "root", Kind: "auto"}, parents)
		if v.Title != tc.title || v.Year != tc.year || v.Series != (tc.episode != 0) || v.Episode != tc.episode || v.Season != tc.season {
			t.Errorf("%s => %+v", tc.name, v)
		}
	}
	if exactFilm([]filmInfo{{ID: 1, Name: "River"}, {ID: 2, Name: "River"}}, "River", "") != nil {
		t.Fatal("ambiguous title should require manual choice")
	}
}
