package vault

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func translationResponse(body any) *http.Response {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(jsonText(body)))}
}

func TestTranslationSettingsAndImport(t *testing.T) {
	a, call, _ := newCinemaTest(t)
	const path = "settings/translation"
	cfg := translationConfig{Enabled: true, URL: "https://model.example.org/v1", Model: "translate", Key: "test-secret"}
	for _, bad := range []string{"http://example.org", "https://127.0.0.1/v1", "https://example.org/?key=test", "https://name@example.org/v1"} {
		input := cfg
		input.URL = bad
		call("PUT", path, input, 400)
	}
	body := call("PUT", path, cfg, 200) + call("GET", path, nil, 200)
	if strings.Contains(body+a.Store.Get(translationKey), cfg.Key) || !strings.Contains(body, `"has_key":true`) {
		t.Fatal("translation key disclosure or missing configuration")
	}
	changed := cfg
	changed.Key = ""
	changed.URL = "https://other.example.org/v1"
	call("PUT", path, changed, 400)
	call("POST", path+"/test", changed, 400)
	changed.URL = cfg.URL
	changed.Model = "second-model"
	call("PUT", path, changed, 200)
	dst, _ := testApp(t)
	if err := replaceData(dst.Store, a.Store); err != nil {
		t.Fatal(err)
	}
	var got translationConfig
	if err := dst.Store.Unseal(dst.Store.Get(translationKey), &got); err != nil || got.Enabled || got.Model != changed.Model || got.Key != cfg.Key {
		t.Fatal("import did not rewrap and disable translation", err)
	}
	call("DELETE", path, nil, 200)
	if a.Store.Get(translationKey) != "" {
		t.Fatal("credentials still present")
	}
}

func TestTranslationFallbackAndCache(t *testing.T) {
	a, call, _ := newCinemaTest(t)
	call("PUT", "cinema/folders/library", jfObject{"kind": "auto", "online": true}, 200)
	v, _, err := a.cinemaItem(t.Context(), "one")
	if err != nil {
		t.Fatal(err)
	}
	f := &filmInfo{Source: "Bangumi", ID: 77, Name: "晨光", Date: "2024-07-13"}
	if _, err = a.Store.DB.Exec("INSERT INTO cinema_matches(lookup,payload,checked,manual) VALUES(?,?,?,1)", v.lookup(), jsonText(f), now()); err != nil {
		t.Fatal(err)
	}
	base := episodeList{1: {Name: "中文标题", Summary: "彼女は走った。", Still: "https://static.tvmaze.com/still.jpg"}, 2: {Name: "The Sun", Summary: "中文简介"}, 3: {}}
	a.catalog.episodes = map[string]episodeCache{episodeKey(f, v.Season): {items: base, expires: time.Now().Add(time.Hour)}}
	load := func() localizedSeason {
		t.Helper()
		var s localizedSeason
		if err := json.Unmarshal([]byte(call("GET", "cinema/episodes/one?detail=1", nil, 200)), &s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	if s := load(); s.Pending || s.Notice == "" || s.Episodes[1].Summary != base[1].Summary {
		t.Fatal("disabled", s)
	}
	hold := make(chan struct{})
	var calls atomic.Int32
	a.translation.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		b, _ := io.ReadAll(r.Body)
		if r.URL.String() != "https://model.example.org/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer test-secret" || r.Header.Get("Cookie") != "" {
			t.Error("unexpected request destination or credentials")
		}
		var payload struct{ Messages []struct{ Content string } }
		var fields map[string]string
		if json.Unmarshal(b, &payload) != nil || len(payload.Messages) != 2 || json.Unmarshal([]byte(payload.Messages[1].Content), &fields) != nil || len(fields) != 2 || fields["1.summary"] != base[1].Summary || fields["2.title"] != "The Sun" {
			t.Error("request should only contain the missing public fields")
		}
		select {
		case <-hold:
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
		return translationResponse(jfObject{"choices": []any{jfObject{"message": jfObject{"content": `{"1.summary":"她跑了起来。","2.title":"太阳"}`}}}}), nil
	})}
	cfg := translationConfig{Enabled: true, URL: "https://model.example.org/v1", Model: "model", Key: "test-secret"}
	call("PUT", "settings/translation", cfg, 200)
	if !load().Pending || !load().Pending {
		close(hold)
		t.Fatal("missing pending state")
	}
	close(hold)
	s := load()
	for deadline := time.Now().Add(2 * time.Second); s.Pending && time.Now().Before(deadline); {
		time.Sleep(5 * time.Millisecond)
		s = load()
	}
	if s.Pending || s.Notice != "" || s.Episodes[1].Summary != "她跑了起来。" || !s.Episodes[1].Translated || s.Episodes[1].Name != "中文标题" || s.Episodes[1].Still != base[1].Still || s.Episodes[2].Name != "太阳" || s.Episodes[2].Summary != "中文简介" || s.Episodes[3].Summary != "" || calls.Load() != 1 {
		t.Fatal(s, calls.Load())
	}
	if base[1].Translated || !japaneseText(base[1].Summary) {
		t.Fatal("provider record overwritten")
	}
	reopened := NewApp(a.Store)
	cached := reopened.localizeEpisodes(f, v.Season, base, false, false)
	if !cached.Episodes[1].Translated || cached.Episodes[2].Original != "The Sun" {
		t.Fatal("missing cached translations", cached)
	}
	official := episodeList{1: {Name: "中文标题", Summary: "新发布的中文简介。"}, 2: {Name: "Another day", Summary: "中文简介"}}
	updated := reopened.localizeEpisodes(f, v.Season, official, false, false)
	if updated.Episodes[1].Translated || updated.Episodes[1].Summary != official[1].Summary || updated.Episodes[2].Name != "Another day" {
		t.Fatal("stale translation", updated)
	}
	// An explicit refresh must bypass the provider cache and prefer new
	// Chinese without resending already translated text to the model.
	a.catalog.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/search/shows" {
			return translationResponse([]any{}), nil
		}
		if r.URL.Path != "/v0/episodes" {
			t.Errorf("unexpected provider %s", r.URL.Host)
		}
		return translationResponse(jfObject{"total": 1, "data": []any{jfObject{"ep": 1, "name_cn": "中文标题", "desc": "新发布的中文简介。"}}}), nil
	})}
	var refreshed localizedSeason
	res := call("POST", "cinema/episodes/one/refresh?detail=1", jfObject{}, 200)
	if err = json.Unmarshal([]byte(res), &refreshed); err != nil || refreshed.Pending || refreshed.Episodes[1].Translated || refreshed.Episodes[1].Summary != official[1].Summary || calls.Load() != 1 {
		t.Fatal("refresh did not prioritize provider", refreshed, err)
	}
	call("DELETE", "settings/translation", nil, 200)
	var count int
	if err := a.Store.DB.QueryRow("SELECT count(*) FROM cinema_translation_cache").Scan(&count); err != nil || count != 0 {
		t.Fatal("cache not cleared", err, count)
	}
}

func TestTranslationFailureAndResponses(t *testing.T) {
	a, call, _ := newCinemaTest(t)
	cfg := translationConfig{Enabled: true, URL: "https://model.example.org/v1/responses", Model: "model", Key: "secret"}
	var calls atomic.Int32
	a.translation.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		b, _ := io.ReadAll(r.Body)
		if r.URL.Path != "/v1/responses" || !strings.Contains(string(b), `"store":false`) {
			t.Error("wrong responses request")
		}
		text := `{"1.title":"not translated"}`
		if calls.Add(1) == 1 {
			text = `{"1.title":"春天的第一日"}`
		}
		return translationResponse(jfObject{"output": []any{jfObject{"content": []any{jfObject{"type": "output_text", "text": text}}}}}), nil
	})}
	call("POST", "settings/translation/test", cfg, 200)
	if a.Store.Get(translationKey) != "" {
		t.Fatal("test saved settings")
	}
	call("PUT", "settings/translation", cfg, 200)
	f := &filmInfo{Source: "TVmaze", ID: 14}
	items := episodeList{1: {Name: "First day"}}
	s := a.localizeEpisodes(f, 1, items, true, false)
	for deadline := time.Now().Add(2 * time.Second); s.Pending && time.Now().Before(deadline); {
		time.Sleep(5 * time.Millisecond)
		s = a.localizeEpisodes(f, 1, items, true, false)
	}
	if s.Pending || s.Notice == "" || s.Episodes[1].Name != "First day" || calls.Load() != 2 {
		t.Fatal("expected original and cooldown", s, calls.Load())
	}
}
