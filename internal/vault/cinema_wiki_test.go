package vault

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func wikiFixture(page, date string) string {
	return jsonText(map[string]any{"parse": map[string]any{
		"pageid": 88, "title": page,
		"text": `<table class="wikitable wikiepisodetable">
<tr><th>总集数</th><th>集数<br>（季）</th><th>标题</th><th>首播日期</th></tr>
<tr><th>65</th><td>1</td><td>黎明<sup>[1]</sup></td><td>` + date + `</td></tr>
<tr><td class="description" colspan="4"><div>天刚亮。<script>ignore</script></div></td></tr>
<tr><th>66</th><td>2</td><td>晨风</td><td>7月20日</td></tr>
<tr><th>67</th><td>3</td><td>Big Boss</td><td>7月27日</td></tr>
<tr><th>87<hr>88</th><td>23<hr>24</td><td>尾声</td><td>10月1日</td></tr>
<tr><td class="description" colspan="4">故事结束。</td></tr>
</table>`,
	}})
}

func TestCinemaChineseSeasonNumbers(t *testing.T) {
	var fixture struct{ Parse struct{ Text string } }
	if err := json.Unmarshal([]byte(wikiFixture("晨光 (第四季)", "2024年7月13日")), &fixture); err != nil {
		t.Fatal(err)
	}
	raw := fixture.Parse.Text
	eps := wikiTable(raw, 88, 4, "2024-07-13")
	if len(eps) != 5 || eps[1].Name != "黎明" || eps[1].Summary != "天刚亮。" || eps[2].Date != "2024-07-20" ||
		eps[3].Name != "Big Boss" || eps[23] != eps[24] || eps[24].Summary != "故事结束。" || eps[65].Name != "" {
		t.Fatal(eps)
	}
	if wikiTable(raw, 88, 4, "2020-07-13") != nil || wikiTable(raw+raw, 88, 4, "2024-07-13") != nil {
		t.Fatal("accepted a remake or ambiguous episode table")
	}
}

func TestCinemaChineseAnimeTable(t *testing.T) {
	raw := `<table class="wikiepisodetable">
<tr><th>话数</th><th>标题<sup>注</sup></th><th>首播日期</th></tr>
<tr><th colspan="3">第1季</th></tr>
<tr><td>第一话</td><td>序章<sup>1</sup><br><small><span lang="ja">あさ</span></small></td><td><b>2024年</b><br>7月14日</td></tr>
<tr><td>第1.5话</td><td>特别篇</td><td>7月18日</td></tr>
<tr><td>第二话</td><td>约定</td><td>7月21日</td></tr>
<tr><th colspan="3">第2季</th></tr>
<tr><td>第一话</td><td>再见</td><td>2026年7月14日</td></tr></table>`
	eps := wikiTable(raw, 90, 1, "2024-07-13")
	if len(eps) != 2 || eps[1].Name != "序章" || eps[2].Date != "2024-07-21" || wikiTable(raw, 90, 2, "2024-07-13") != nil {
		t.Fatal(eps)
	}
}

func TestCinemaChineseMerge(t *testing.T) {
	current := episodeList{
		1: {Name: "Before", Summary: "已有中文简介", Still: "cover", Duration: 123},
		2: {Name: "中文名", Summary: "あさの物語"},
		3: {Name: "Later", Date: "2024-07-13"},
	}
	mergeEpisodes(current, episodeList{
		1: {Name: "清晨", Summary: "Other", WikiPage: 11},
		2: {Name: "English", Summary: "新的中文简介", WikiPage: 11},
		3: {Name: "错集", Date: "2024-07-25"},
		4: {Name: "多余"},
	}, true)
	if current[1].Name != "清晨" || current[1].Summary != "已有中文简介" || current[1].Still != "cover" || current[1].Duration != 123 ||
		current[2].Name != "中文名" || current[2].Summary != "新的中文简介" || current[2].WikiPage != 11 ||
		current[3].Name != "Later" || len(current) != 3 {
		t.Fatal(current)
	}
}

func TestCinemaTVmazeChineseBridge(t *testing.T) {
	original := filmInfo{Source: "TVmaze", Name: "First light", ID: 77, Date: "2024-07-13"}
	c := catalogSearch{client: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		var body string
		switch r.URL.Path {
		case "/shows/77/episodes":
			body = `[{"season":1,"number":1,"name":"First","summary":"First day","airdate":"2024-07-13","image":{"medium":"https://static.tvmaze.com/a.jpg"}}]`
		case "/shows/77/akas":
			body = `[{"name":"朝の光","country":{"code":"JP"}}]`
		case "/v0/search/subjects":
			body = `{"data":[{"id":56,"name_cn":"晨光","name":"朝の光","date":"2024-07-14"}]}`
		case "/v0/episodes":
			body = `{"data":[{"sort":1,"name_cn":"清晨","name":"あさ","desc":"天亮了。","airdate":"2024-07-14"}]}`
		default:
			return nil, fmt.Errorf("unexpected %s", r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}}
	list := c.seasonEpisodes(t.Context(), &original, 1)
	if len(list) != 1 || list[1].Name != "清晨" || list[1].Original != "あさ" || list[1].Summary != "天亮了。" ||
		list[1].Still == "" || original.Name != "First light" || original.ID != 77 || original.Aliases != nil {
		t.Fatal(original, list)
	}
}

func TestCinemaAnimeSupplement(t *testing.T) {
	const result = `<div class="vsub-text">
<a class="title" href="/bk/321">晨光</a><a>2024-07-13</a></div>`
	const detail = `<h1 class="bkir-title">《晨光》</h1>
<div class="ep-sub2"><h3 class="ep-title">PV</h3><p class="ep-desc">预告</p></div>
<div class="ep-sub2"><span class="ep-premi">2024-07-13</span>
<h3 class="ep-title"><a>第1话 晨风</a></h3><p class="ep-desc">太阳升起。<script>ignore</script></p></div>`
	for _, tc := range []struct {
		name, search, page string
		want               int
	}{
		{"match", result, detail, 1},
		{"ambiguous", result + strings.ReplaceAll(result, "321", "322"), detail, 0},
		{"unrelated", result, strings.ReplaceAll(detail, "晨光", "海洋"), 0},
		{"wrong date", result, strings.ReplaceAll(detail, "2024-07-13", "2025-07-13"), 0},
		{"external link", strings.ReplaceAll(result, "/bk/", "https://example.org/bk/"), detail, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := catalogSearch{client: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.URL.Host != "www.anibk.com" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
					t.Fatal(r.URL)
				}
				body := tc.search
				switch r.URL.Path {
				case "/list/---------":
					if r.URL.Query().Get("kw") != "晨光" {
						t.Fatal(r.URL)
					}
				case "/bk/321":
					body = tc.page
				default:
					t.Fatal(r.URL)
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
			})}}
			got, err := c.animeEpisodes(t.Context(), filmInfo{Name: "晨光"}, "2024-07-14")
			if err != nil || len(got) != tc.want || (tc.want > 0 && (got[1].Name != "晨风" || got[1].Summary != "太阳升起。" || got[1].AnimeID != 321)) {
				t.Fatal(got, err)
			}
		})
	}
}

func TestCinemaLocalizedCacheSurvivesOutage(t *testing.T) {
	f := &filmInfo{Source: "TVmaze", ID: 42, Name: "晨光", Date: "2024-07-13"}
	key := episodeKey(f, 1)
	c := catalogSearch{episodes: map[string]episodeCache{key: {items: episodeList{1: {Name: "晨风", Summary: "天亮了。", WikiPage: 88}}}}}
	c.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/shows/42/episodes" {
			return nil, fmt.Errorf("source offline")
		}
		body := `[{"season":1,"number":1,"name":"Daybreak","summary":"Morning","runtime":24}]`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	ep := c.seasonEpisodes(t.Context(), f, 1)[1]
	if ep.Name != "晨风" || ep.Summary != "天亮了。" || ep.Duration != 1440 || ep.WikiPage != 88 || time.Until(c.episodes[key].expires) > 6*time.Minute {
		t.Fatal(ep)
	}
}
