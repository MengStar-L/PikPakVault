package vault

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestCinemaSeasonCollections(t *testing.T) {
	folder := cinemaFolder{ID: "lib", Kind: "auto"}
	parents := map[string]Node{"lib": {ID: "lib", Name: "爱情公寓系列1-5季全集+番外篇+大电影.2009-2020.4K.无水印"}}
	var group string
	seen := map[string]bool{}
	for i, year := range []string{"2009", "2011", "2012", "2014", "2020"} {
		label := []string{"01 爱情公寓1", "02.爱情公寓2", "03 爱情公寓第三季", "04 爱情公寓4", "09 爱情公寓5"}[i]
		parents["season"] = Node{ID: "season", ParentID: "lib", Name: label + "." + year + ".4K"}
		v := cinemaEntry(Node{ID: "ep", Name: "第十二集.mkv", ParentID: "season"}, folder, parents)
		if i == 0 {
			group = v.Group
		}
		if !v.Series || v.Group != group || v.Title != "爱情公寓" || v.Year != year || v.Season != i+1 || v.Episode != 12 || seen[v.lookup()] {
			t.Fatalf("%s: %+v", label, v)
		}
		seen[v.lookup()] = true
	}
	parents["side"] = Node{ID: "side", ParentID: "lib", Name: "05 爱情公寓番外篇：辣味英雄传第一季.2015"}
	spinoff := cinemaEntry(Node{ParentID: "side", Name: "01.mkv"}, folder, parents)
	movie := cinemaEntry(Node{ParentID: "lib", Name: "08 爱情公寓大电影.2018.4K.mp4"}, folder, parents)
	if !spinoff.Series || spinoff.Group == group || movie.Series || movie.Title != "爱情公寓大电影" {
		t.Fatal(spinoff, movie)
	}
	anime := cinemaEntry(Node{ParentID: "root", Name: "[KitaujiSub] Make Heroine ga Oosugiru! [01][WebRip][HEVC_AAC][CHS_JP].mp4"}, folder, nil)
	if anime.Title != "Make Heroine ga Oosugiru!" || anime.Episode != 1 || anime.Season != 1 {
		t.Fatal(anime)
	}
	a := cinemaEntry(Node{ParentID: "root", Name: "晨光.2009.第1集.mkv"}, folder, nil)
	b := cinemaEntry(Node{ParentID: "root", Name: "晨光.2020.第1集.mkv"}, folder, nil)
	if a.Group == b.Group {
		t.Fatal("different productions merged")
	}
}

func TestCinemaSeasonSubjects(t *testing.T) {
	list := []filmInfo{
		{ID: 1, Name: "爱情公寓", Platform: "华语剧", Date: "2009-08-05"},
		{ID: 2, Name: "爱情公寓", Platform: "电影", Date: "2018-08-10"},
		{ID: 3, Name: "爱情公寓5", Date: "2020-01-12"},
		{ID: 4, Name: "爱情公寓番外篇第一季", Aliases: []string{"辣味英雄传"}},
		{ID: 5, Name: "爱情公寓番外篇第二季", Aliases: []string{"辣味英雄传第二季"}},
		{ID: 6, Name: "爱情公寓外传之开心原力"},
	}
	for _, tc := range []struct {
		title      string
		season, id int
	}{
		{"爱情公寓", 1, 1}, {"爱情公寓", 5, 3}, {"爱情公寓番外篇：辣味英雄传", 1, 4}, {"爱情公寓番外篇：辣味英雄传", 2, 5}, {"爱情公寓番外篇：开心原力", 1, 6},
	} {
		if f := bangumiSeason(list, tc.title, "", tc.season); f == nil || f.ID != tc.id {
			t.Errorf("%+v: %+v", tc, f)
		}
	}
	if bangumiSeason(list, "爱情公寓", "", 3) != nil || bangumiSeason(list, "爱情公寓", "2009", 5) != nil {
		t.Fatal("season or year mismatch")
	}
}

func TestCinemaEpisodeMetadataAndJellyfin(t *testing.T) {
	a, call, _ := newCinemaTest(t)
	call("PUT", "cinema/folders/library", jfObject{"kind": "auto", "online": true}, 200)
	if _, err := a.Store.DB.Exec("UPDATE nodes SET name='Season 01' WHERE id='season'"); err != nil {
		t.Fatal(err)
	}
	v, _, err := a.cinemaItem(t.Context(), "one")
	if err != nil {
		t.Fatal(err)
	}
	f := filmInfo{Source: "Bangumi", ID: 77, Name: "晨光", Original: "Morning", Date: "2024-07-13", Summary: "全剧简介", Poster: "https://lain.bgm.tv/show.jpg"}
	if _, err := a.Store.DB.Exec("INSERT INTO cinema_matches(lookup,payload,checked,manual) VALUES(?,?,?,1)", v.lookup(), jsonText(f), now()); err != nil {
		t.Fatal(err)
	}
	var count atomic.Int32
	a.catalog.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		count.Add(1)
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || strings.Contains(r.URL.String(), "library") {
			t.Fatal("private data sent")
		}
		var body string
		switch r.URL.Path {
		case "/v0/episodes":
			if r.URL.Query().Get("subject_id") != "77" || r.URL.Query().Get("type") != "0" {
				t.Fatal(r.URL)
			}
			body = `{"total":3,"data":[{"sort":1,"ep":1,"name_cn":"清晨","name":"Dawn","desc":"<p>日出</p>","airdate":"2024-07-13","duration_seconds":1440},{"sort":1.5,"ep":1,"name":"Special"},{"sort":2,"name":"Two","airdate":"2024-07-20"}]}`
		case "/search/shows":
			body = `[{"show":{"id":13,"name":"Sunrise","premiered":"2024-07-14"}}]`
		case "/shows/13/akas":
			body = `[{"name":"Morning"}]`
		case "/shows/13/episodes":
			body = `[{"season":1,"number":1,"name":"Sun","airdate":"2024-07-14","image":{"medium":"https://static.tvmaze.com/one.jpg"}},{"season":1,"number":2,"airdate":"2024-10-01","image":{"medium":"https://static.tvmaze.com/other.jpg"}},{"season":2,"number":1,"name":"Wrong season"}]`
		case "/w/api.php":
			if r.URL.Host != "zh.wikipedia.org" || r.URL.Query().Get("page") != "晨光 (第一季)" {
				t.Fatal(r.URL)
			}
			body = wikiFixture("晨光 (第一季)", "2024年7月13日")
		default:
			t.Fatal(r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}
	var eps episodeList
	if err = json.Unmarshal([]byte(call("GET", "cinema/episodes/one", nil, 200)), &eps); err != nil {
		t.Fatal(err)
	}
	if len(eps) != 2 || eps[1].Name != "清晨" || eps[1].Summary != "日出" || eps[1].Still != "https://static.tvmaze.com/one.jpg" || eps[2].Still != "" || eps[2].Name != "晨风" {
		t.Fatal(eps)
	}
	call("GET", "cinema/episodes/one", nil, 200)
	token := ID() + ID()
	if _, err = a.Store.DB.Exec("INSERT INTO sessions(id,csrf,expires) VALUES(?,?,?)", "jf:"+tokenHash(token), "a", now()+300); err != nil {
		t.Fatal(err)
	}
	handler := a.Handler(nil)
	get := func(endpoint string, auth bool, status int) []byte {
		t.Helper()
		req := httptest.NewRequest("GET", "/jellyfin/"+endpoint, nil)
		if auth {
			req.Header.Set("X-Emby-Token", token)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s returned %d %s", endpoint, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	type dto struct {
		Name, Overview, PremiereDate string
		RunTimeTicks                 int64
		ImageTags                    map[string]string
	}
	var page struct{ Items []dto }
	path := fmt.Sprintf("Shows/%s/Episodes?seasonId=%s", jfID("show", v.Group), jfID("season", v.Group+"/1"))
	if err = json.Unmarshal(get(path, true, 200), &page); err != nil || len(page.Items) != 1 {
		t.Fatal(err, page)
	}
	ep := page.Items[0]
	if ep.Name != "清晨" || ep.Overview != "日出" || !strings.HasPrefix(ep.PremiereDate, "2024-07-13") || ep.RunTimeTicks != 1440*jfTicks {
		t.Fatal(ep)
	}
	var item dto
	if err = json.Unmarshal(get("Items/"+jfVideoID("one"), true, 200), &item); err != nil || item.Name != ep.Name {
		t.Fatal(err, item)
	}
	still := fixtureImage("episode")
	a.MediaHTTP = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != eps[1].Still {
			t.Fatal(r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(still)), Request: r}, nil
	})}
	link := "items/" + jfVideoID("one") + "/Images/Primary?tag=" + ep.ImageTags["Primary"]
	if !bytes.Equal(get(link, false, 200), still) || count.Load() != 5 {
		t.Fatal("wrong image or uncached season", count.Load())
	}
	get(link+"x", false, 401)
	call("PUT", "cinema/folders/library", jfObject{"kind": "auto", "online": false}, 200)
	call("GET", "cinema/episodes/one", nil, 409)
	if strings.Contains(string(get(path, true, 200)), "清晨") || count.Load() != 5 {
		t.Fatal("online metadata used for offline library")
	}
}

func TestCinemaTVEpisodeFallback(t *testing.T) {
	c := catalogSearch{client: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/shows/11/episodes" {
			t.Fatal(r.URL)
		}
		body := `[{"season":1,"number":1,"name":"Other"},{"season":2,"number":1,"name":"New","summary":"<p>A &amp; B</p>","runtime":25,"image":{"medium":"https://unknown.invalid/image"}},{"season":2,"number":2,"name":"Next"}]`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}}
	list := c.seasonEpisodes(t.Context(), &filmInfo{ID: 11, Source: "TVmaze"}, 2)
	if len(list) != 2 || list[1].Name != "New" || list[1].Still != "" || list[1].Duration != 1500 || list[1].Summary != "A & B" {
		t.Fatal(list)
	}
}

func TestCinemaCachedSeasonRecovery(t *testing.T) {
	f := &filmInfo{Source: "TVmaze", ID: 99}
	key := episodeKey(f, 1)
	c := catalogSearch{episodes: map[string]episodeCache{key: {items: episodeList{1: {Name: "旧集名", Still: "https://static.tvmaze.com/1.jpg"}}}}}
	requests := 0
	c.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		requests++
		return nil, fmt.Errorf("offline")
	})}
	for range 2 {
		if got := c.seasonEpisodes(t.Context(), f, 1)[1]; got.Name != "旧集名" || got.Still == "" {
			t.Fatal(got)
		}
	}
	if requests != 1 || time.Until(c.episodes[key].expires) > 6*time.Minute {
		t.Fatal("missing retry backoff", requests)
	}
}

func TestCinemaTVSeasonYear(t *testing.T) {
	c := catalogSearch{client: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		var body string
		switch r.URL.Path {
		case "/v0/search/subjects":
			body = `{"data":[]}`
		case "/search/shows":
			body = `[{"show":{"id":1,"name":"Morning","premiered":"2020-05-01","image":{"medium":"https://static.tvmaze.com/p.jpg"}}}]`
		case "/shows/1/seasons":
			body = `[{"number":1,"premiereDate":"2020-05-01"},{"number":2,"premiereDate":"2021-05-01"}]`
		default:
			t.Fatal(r.URL.Path)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}}
	_, f, _, _ := c.searchSeason(t.Context(), "Morning", "2021", true, false, 2)
	if f == nil || f.ID != 1 {
		t.Fatal(f)
	}
}

func TestCinemaLegacyShowMapping(t *testing.T) {
	a, call, list := newCinemaTest(t)
	call("PUT", "cinema/folders/library", jfObject{"kind": "auto", "online": true}, 200)
	v, _, err := a.cinemaItem(t.Context(), "one")
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{"TVmaze", "Bangumi"} {
		f := filmInfo{Source: source, ID: 99, Name: "手动选择"}
		if _, err := a.Store.DB.Exec("INSERT OR REPLACE INTO cinema_matches(lookup,payload,checked,manual) VALUES(?,?,?,1)", v.showLookup(), jsonText(f), now()); err != nil {
			t.Fatal(err)
		}
		hit, err := a.cachedVideo(t.Context(), v)
		if err != nil || (hit.Info != nil) != (source == "TVmaze") || (list().Metadata[v.lookup()] != nil) != (source == "TVmaze") {
			t.Fatal(source, err, hit)
		}
	}
}
