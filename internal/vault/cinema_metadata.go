package vault

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type filmInfo struct {
	Source   string  `json:"source"`
	ID       int     `json:"id"`
	Name     string  `json:"name"`
	Original string  `json:"original,omitempty"`
	Date     string  `json:"date,omitempty"`
	Poster   string  `json:"poster,omitempty"`
	Summary  string  `json:"summary,omitempty"`
	Score    float64 `json:"score,omitempty"`
}
type filmMatch struct {
	Info    *filmInfo
	Checked int64
	Manual  bool
}

func (m filmMatch) valid() bool {
	ttl := int64(7 * 86400)
	if m.Info == nil {
		ttl = 12 * 3600
	}
	return m.Manual || now()-m.Checked < ttl
}

func (v cinemaVideo) lookup() string {
	// Cache a single result across seasons and episodes, independent of any
	// expiring cloud URL. Separate different release years and films vs. shows.
	return tokenHash(jsonText([]any{normalizedTitle(v.Title), v.Year, v.Series}))
}
func decodeFilm(raw string, m *filmMatch) bool {
	if err := json.Unmarshal([]byte(raw), &m.Info); err != nil {
		return false
	}
	if f := m.Info; f != nil {
		if (f.Source != "Bangumi" && f.Source != "TVmaze") || f.ID <= 0 {
			return false
		}
		f.Poster = safePoster(f.Poster)
	}
	return true
}

func readFilmCache(tx *sql.Tx) (map[string]filmMatch, error) {
	rows, e := tx.Query(`SELECT lookup,payload,checked,manual FROM cinema_matches`)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	cache := map[string]filmMatch{}
	for rows.Next() {
		var key, payload string
		var m filmMatch
		if e = rows.Scan(&key, &payload, &m.Checked, &m.Manual); e != nil {
			return nil, e
		}
		if decodeFilm(payload, &m) {
			cache[key] = m
		}
	}
	return cache, rows.Err()
}

type catalogSearch struct {
	mu     sync.Mutex
	next   time.Time
	client *http.Client
}

func (c *catalogSearch) request(ctx context.Context, endpoint, body string, out any) error {
	// All destinations are fixed by the server. Never forward vault cookies,
	// credentials, file links or directory paths to a metadata service.
	method := "GET"
	if body != "" {
		method = "POST"
	}
	req, e := http.NewRequestWithContext(ctx, method, endpoint, strings.NewReader(body))
	if e != nil {
		return e
	}
	req.Header.Set("User-Agent", "MengStar-L/PikPakVault/"+Version+" (https://github.com/MengStar-L/PikPakVault)")
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")
	if wait := time.Until(c.next); wait > 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
	c.next = time.Now().Add(350 * time.Millisecond)
	if c.client == nil {
		c.client = &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	resp, e := c.client.Do(req)
	if e != nil {
		return e
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		c.next = time.Now().Add(15 * time.Second)
	}
	if resp.StatusCode != 200 {
		return fmt.Errorf("catalog HTTP %d", resp.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(out)
}

var htmlTags = regexp.MustCompile(`<[^>]*>`)

func safePoster(raw string) string {
	u, e := url.Parse(raw)
	if e != nil || u.Scheme != "https" || u.User != nil {
		return ""
	}
	switch u.Host {
	case "lain.bgm.tv", "lain.bangumi.tv", "lain.chii.in", "static.tvmaze.com":
		return u.String()
	}
	return ""
}
func cleanFilm(f filmInfo) filmInfo {
	f.Poster = safePoster(f.Poster)
	f.Summary = strings.TrimSpace(html.UnescapeString(htmlTags.ReplaceAllString(f.Summary, " ")))
	if text := []rune(f.Summary); len(text) > 700 {
		f.Summary = string(text[:700]) + "…"
	}
	if f.Name == "" {
		f.Name = f.Original
	}
	return f
}
func (c *catalogSearch) bangumi(ctx context.Context, title string) ([]filmInfo, error) {
	var result struct {
		Data []struct {
			ID            int
			Name          string
			NameCN        string `json:"name_cn"`
			Date, Summary string
			Images        struct{ Common, Large, Medium string }
			Rating        struct{ Score float64 }
		}
	}
	body := jsonText(map[string]any{"keyword": title, "sort": "match", "filter": map[string]any{"type": []int{2, 6}}})
	if e := c.request(ctx, "https://api.bgm.tv/v0/search/subjects?limit=10", body, &result); e != nil {
		return nil, e
	}
	out := []filmInfo{}
	for _, r := range result.Data {
		if r.ID <= 0 {
			continue
		}
		pic := r.Images.Common
		if pic == "" {
			pic = r.Images.Large
		}
		if pic == "" {
			pic = r.Images.Medium
		}
		out = append(out, cleanFilm(filmInfo{Source: "Bangumi", ID: r.ID, Name: r.NameCN, Original: r.Name, Date: r.Date, Summary: r.Summary, Poster: pic, Score: r.Rating.Score}))
	}
	return out, nil
}

func (c *catalogSearch) tvmaze(ctx context.Context, title string) ([]filmInfo, error) {
	var result []struct {
		Show struct {
			ID                       int
			Name, Premiered, Summary string
			Image                    struct{ Medium string }
			Rating                   struct{ Average float64 }
		}
	}
	if e := c.request(ctx, "https://api.tvmaze.com/search/shows?q="+url.QueryEscape(title), "", &result); e != nil {
		return nil, e
	}
	out := []filmInfo{}
	for _, entry := range result {
		s := entry.Show
		if s.ID <= 0 {
			continue
		}
		out = append(out, cleanFilm(filmInfo{Source: "TVmaze", ID: s.ID, Name: s.Name, Original: s.Name, Date: s.Premiered, Summary: s.Summary, Poster: s.Image.Medium, Score: s.Rating.Average}))
	}
	return out, nil
}
func exactFilm(results []filmInfo, title, year string) *filmInfo {
	wanted := normalizedTitle(title)
	if wanted == "" {
		return nil
	}
	var found *filmInfo
	for _, f := range results {
		if year != "" && !strings.HasPrefix(f.Date, year) {
			continue
		}
		if normalizedTitle(f.Name) == wanted || normalizedTitle(f.Original) == wanted {
			if found != nil && found.ID != f.ID {
				return nil // Ambiguous dates or remakes require a manual choice.
			}
			found = &f
		}
	}
	return found
}

func (a *App) cinemaMatch(w http.ResponseWriter, r *http.Request) error {
	var input struct {
		Query   string `json:"query"`
		Refresh bool   `json:"refresh"`
		Choose  int    `json:"choose"`
		Source  string `json:"source"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	input.Query = strings.TrimSpace(input.Query)
	manual := input.Query != ""
	if utf8.RuneCountInString(input.Query) > 120 || strings.ContainsAny(input.Query, "\r\n") || input.Choose != 0 && !manual {
		return fail(400, "请输入有效片名")
	}
	c := &a.catalog
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := r.Context().Err(); err != nil {
		return err
	}
	v, f, e := a.cinemaItem(r.Context(), r.PathValue("id"))
	if e != nil {
		return e
	}
	if !f.Online {
		return fail(409, "该文件夹已关闭联网匹配")
	}
	key := v.lookup()
	var cached filmMatch
	var raw string
	e = a.Store.DB.QueryRow(`SELECT payload,checked,manual FROM cinema_matches WHERE lookup=?`, key).Scan(&raw, &cached.Checked, &cached.Manual)
	if e == nil {
		if !decodeFilm(raw, &cached) {
			cached = filmMatch{}
		}
	} else if !errors.Is(e, sql.ErrNoRows) {
		return e
	}
	send := func(info *filmInfo, offline bool) {
		writeJSON(w, 200, map[string]any{"metadata": info, "offline": offline})
	}
	if !manual && !input.Refresh && cached.valid() {
		send(cached.Info, false)
		return nil
	}
	query := v.Title
	if manual {
		query = input.Query
	}
	if utf8.RuneCountInString(query) > 120 || normalizedTitle(query) == "" {
		send(nil, false)
		return nil
	}
	ctx, cancel := context.WithTimeout(r.Context(), 11*time.Second)
	defer cancel()
	results, firstErr := c.bangumi(ctx, query)
	info := exactFilm(results, query, v.Year)
	var secondErr error
	if v.Series && (manual || info == nil || info.Poster == "") {
		var more []filmInfo
		more, secondErr = c.tvmaze(ctx, query)
		results = append(results, more...)
		if alt := exactFilm(more, query, v.Year); alt != nil && (info == nil || alt.Poster != "") {
			info = alt
		}
	}
	if manual {
		if len(results) == 0 && (firstErr != nil || secondErr != nil) {
			return fail(502, "暂时无法连接资料源")
		}
		if input.Choose == 0 {
			writeJSON(w, 200, map[string]any{"results": results})
			return nil
		}
		info = nil
		for _, opt := range results {
			if opt.ID == input.Choose && opt.Source == input.Source {
				info = &opt
				break
			}
		}
		if info == nil {
			return fail(409, "结果已变化，请重新搜索")
		}
	}
	if info == nil && (firstErr != nil || secondErr != nil) {
		send(cached.Info, true)
		return nil
	}
	latest, folder, e := a.cinemaItem(r.Context(), v.ID)
	if e != nil {
		return e
	}
	if !folder.Online || latest.lookup() != key || latest.Folder != v.Folder {
		return fail(409, "目录或片名已变化，请刷新")
	}
	if _, e = a.Store.DB.Exec(`INSERT INTO cinema_matches(lookup,payload,checked,manual) VALUES(?,?,?,?)
 ON CONFLICT(lookup) DO UPDATE SET payload=excluded.payload,checked=excluded.checked,manual=excluded.manual`, key, jsonText(info), now(), manual); e != nil {
		return e
	}
	send(info, false)
	return nil
}
