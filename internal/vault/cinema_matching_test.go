package vault

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestCinemaBilingualAndAlternateTitles(t *testing.T) {
	c := catalogSearch{}
	c.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		body := ""
		switch r.URL.Path {
		case "/v0/search/subjects":
			b, _ := io.ReadAll(r.Body)
			body = `{"data":[]}`
			if strings.Contains(string(b), `"keyword":"負けヒロインが多すぎる！"`) {
				body = `{"data":[{"id":22,"name":"負けヒロインが多すぎる！","name_cn":"败犬女主太多了！","date":"2024-07-14","images":{"common":"https://lain.bgm.tv/local.jpg"}}]}`
			}
			if strings.Contains(string(b), `"keyword":"尼古喵喵"`) {
				body = `{"data":[{"id":1,"name":"ヤニねこ","name_cn":"尼古喵喵","images":{"common":"https://lain.bgm.tv/p.jpg"},"infobox":[{"key":"别名","value":[{"v":"Yani Neko"}]}]}]}`
			}
		case "/search/shows":
			body = `[{"show":{"id":77850,"name":"Makeine: Too Many Losing Heroines!","premiered":"2024-07-14","image":{"medium":"https://static.tvmaze.com/cover.jpg"}}}]`
		case "/shows/77850/akas":
			body = `[{"name":"負けヒロインが多すぎる！"},{"name":"Make Heroine ga Oosugiru!"}]`
		default:
			t.Fatal(r.URL.Path)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}, Request: r}, nil
	})}
	results, hit, reason, offline := c.search(context.Background(), "尼古喵喵 Yanineko", "", true, false)
	if offline || hit == nil || hit.ID != 1 || hit.Poster == "" || exactFilm(results, "YaniNeko", "") == nil || exactFilm(results, "ヤニねこ", "") == nil {
		t.Fatal(hit, reason)
	}
	_, hit, reason, offline = c.search(context.Background(), "Make Heroine ga Oosugiru!", "2024", true, false)
	if offline || hit == nil || hit.ID != 22 || hit.Name != "败犬女主太多了！" || hit.Poster == "" {
		t.Fatal(hit, reason)
	}
	_, hit, _, _ = c.search(context.Background(), "Make Heroine ga Oosugiru!", "2020", true, false)
	if hit != nil {
		t.Fatal("matched the wrong year")
	}
}
func TestCinemaRetryIsolation(t *testing.T) {
	a, call, list := newCinemaTest(t)
	call("PUT", "cinema/folders/library", map[string]any{"kind": "auto", "online": true}, 200)
	count := 0
	a.catalog.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		count++
		status := 200
		body := `{"data":[]}`
		if count > 1 {
			status = 429
		}
		if r.URL.Host == "api.tvmaze.com" {
			status = 200
			body = `[{"show":{"id":1,"name":"晨光","image":{"medium":"https://static.tvmaze.com/a.jpg"}}}]`
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}, Request: r}, nil
	})}
	for i := 0; i < 2; i++ {
		if !strings.Contains(call("POST", "cinema/match/film", map[string]any{}, 200), "没有找到") {
			t.Fatal("missing reason")
		}
	}
	if count != 1 {
		t.Fatal("miss was not cached")
	}
	for _, v := range list().Items {
		if v.ID == "film" && (v.MatchReason == "" || !v.Matched) {
			t.Fatal("missing cached reason")
		}
	}
	if !strings.Contains(call("POST", "cinema/match/film", map[string]any{"retry": true}, 200), "Bangumi 请求过于频繁") || count != 2 {
		t.Fatal("retry ignored")
	}
	if !strings.Contains(call("POST", "cinema/match/one", map[string]any{}, 200), "TVmaze") {
		t.Fatal("one offline provider stopped other matches")
	}
}

func TestCinemaManualRetryIsPreserved(t *testing.T) {
	a, call, list := newCinemaTest(t)
	call("PUT", "cinema/folders/library", map[string]any{"kind": "auto", "online": true}, 200)
	for _, v := range list().Items {
		if v.ID != "film" {
			continue
		}
		if _, err := a.Store.DB.Exec(`INSERT INTO cinema_matches(lookup,payload,checked,manual) VALUES(?,?,?,1)`, v.LookupKey, jsonText(filmInfo{Source: "Bangumi", ID: 100, Name: "已锁定"}), now()); err != nil {
			t.Fatal(err)
		}
	}
	a.catalog.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		t.Fatal("manual selection was re-queried")
		return nil, nil
	})}
	if !strings.Contains(call("POST", "cinema/match/film", map[string]any{"retry": true}, 200), "已锁定") {
		t.Fatal("manual selection lost")
	}
}
