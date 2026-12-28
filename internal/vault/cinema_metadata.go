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
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

type filmInfo struct {
	Aliases  []string `json:"-"`
	Platform string   `json:"platform,omitempty"`
	Source   string   `json:"source"`
	ID       int      `json:"id"`
	Name     string   `json:"name"`
	Original string   `json:"original,omitempty"`
	Date     string   `json:"date,omitempty"`
	Poster   string   `json:"poster,omitempty"`
	Summary  string   `json:"summary,omitempty"`
	Score    float64  `json:"score,omitempty"`
}
type filmMatch struct {
	Reason  string `json:"reason,omitempty"`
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
	// Bangumi publishes each season as a separate subject. Preserve the
	// existing cache key for movies and the first season.
	if v.Series && v.Season != 1 {
		return tokenHash(jsonText([]any{normalizedTitle(v.Title), v.Year, true, v.Season}))
	}
	return v.showLookup()
}
func (v cinemaVideo) showLookup() string {
	return tokenHash(jsonText([]any{normalizedTitle(v.Title), v.Year, v.Series}))
}

// Older versions stored one manual TVmaze choice for the whole series.
// Its episode list is season-aware, unlike a single Bangumi subject.
func (m filmMatch) isShowChoice() bool {
	return m.Manual && m.Info != nil && m.Info.Source == "TVmaze"
}
func decodeFilm(raw string, m *filmMatch) bool {
	var miss struct {
		Reason string `json:"reason"`
	}
	if json.Unmarshal([]byte(raw), &miss) == nil && miss.Reason != "" {
		m.Reason = miss.Reason
		return true
	}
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
	mu       sync.Mutex
	next     map[string]time.Time
	locks    cacheLocks
	client   *http.Client
	episodes map[string]episodeCache
	store    *Store
}

func (c *catalogSearch) request(ctx context.Context, endpoint, body string, out any) error {
	return c.fetch(ctx, endpoint, body, "application/json", func(r io.Reader) error {
		return json.NewDecoder(r).Decode(out)
	})
}

func (c *catalogSearch) fetch(ctx context.Context, endpoint, body, accept string, read func(io.Reader) error) error {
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
	req.Header.Set("Accept", accept)
	c.mu.Lock()
	host := req.URL.Host
	if c.next == nil {
		c.next = make(map[string]time.Time)
	}
	if c.client == nil {
		c.client = &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	client := c.client
	wait := time.Until(c.next[host])
	if wait > 2*time.Second {
		c.mu.Unlock()
		return fmt.Errorf("catalog HTTP 429")
	}
	c.next[host] = time.Now().Add(max(wait, 0) + 350*time.Millisecond)
	c.mu.Unlock()
	if wait > 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
	resp, e := client.Do(req)
	if e != nil {
		return e
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		c.mu.Lock()
		c.next[host] = time.Now().Add(15 * time.Second)
		c.mu.Unlock()
	}
	if resp.StatusCode != 200 {
		return fmt.Errorf("catalog HTTP %d", resp.StatusCode)
	}
	return read(io.LimitReader(resp.Body, 2<<20))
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
	f.Name = strings.TrimSpace(f.Name)
	f.Original = strings.TrimSpace(f.Original)
	f.Poster = safePoster(f.Poster)
	f.Summary = strings.TrimSpace(html.UnescapeString(htmlTags.ReplaceAllString(f.Summary, " ")))
	if text := []rune(f.Summary); len(text) > 700 {
		f.Summary = string(text[:700]) + "…"
	}
	if f.Name == "" || (!chineseText(f.Name) && chineseText(f.Original)) {
		f.Name = f.Original
	}
	return f
}

func chineseText(s string) bool {
	han := false
	for _, r := range s {
		if unicode.In(r, unicode.Hiragana, unicode.Katakana, unicode.Hangul) {
			return false
		}
		han = han || unicode.Is(unicode.Han, r)
	}
	return han
}

func japaneseText(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return unicode.In(r, unicode.Hiragana, unicode.Katakana) })
}

func (c *catalogSearch) bangumi(ctx context.Context, title string) ([]filmInfo, error) {
	var result struct {
		Data []struct {
			ID      int
			Name    string
			Infobox []struct {
				Key   string
				Value any
			}
			NameCN                  string `json:"name_cn"`
			Date, Summary, Platform string
			Images                  struct{ Common, Large, Medium string }
			Rating                  struct{ Score float64 }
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
		var aliases []string
		for _, field := range r.Infobox {
			if field.Key != "别名" && field.Key != "別名" {
				continue
			}
			switch values := field.Value.(type) {
			case string:
				aliases = append(aliases, values)
			case []any:
				for _, val := range values {
					if row, ok := val.(map[string]any); ok {
						val = row["v"]
					}
					if name, ok := val.(string); ok {
						aliases = append(aliases, name)
					}
				}
			}
		}
		out = append(out, cleanFilm(filmInfo{Aliases: aliases, Platform: r.Platform, Source: "Bangumi", ID: r.ID, Name: r.NameCN, Original: r.Name, Date: r.Date, Summary: r.Summary, Poster: pic, Score: r.Rating.Score}))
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
func (c *catalogSearch) tvAliases(ctx context.Context, f *filmInfo) error {
	var aka []struct {
		Name    string
		Country struct{ Code string }
	}
	if err := c.request(ctx, fmt.Sprintf("https://api.tvmaze.com/shows/%d/akas", f.ID), "", &aka); err != nil {
		return err
	}
	f.Aliases = []string{}
	for _, a := range aka {
		f.Aliases = append(f.Aliases, a.Name)
		if chineseText(a.Name) && !chineseText(f.Name) && a.Country.Code != "JP" {
			f.Name = a.Name
		}
	}
	return nil
}

// A TVmaze selection may predate localization or be a manual match. Only
// bridge to a unique subject with the same season and premiere, never by rank.
func (c *catalogSearch) localizedSubject(ctx context.Context, f *filmInfo, season int, premiere string) (*filmInfo, error) {
	if _, err := time.Parse(time.DateOnly, premiere); err != nil || f.Name == "" {
		return nil, nil
	}
	if f.Aliases == nil && !chineseText(f.Name) && !japaneseText(f.Name) {
		if err := c.tvAliases(ctx, f); err != nil {
			return nil, err
		}
	}
	for _, name := range append([]string{f.Name, f.Original}, f.Aliases...) {
		if (!chineseText(name) && !japaneseText(name)) || utf8.RuneCountInString(name) > 120 {
			continue
		}
		query := name
		if season > 1 {
			query += strconv.Itoa(season)
		}
		list, err := c.bangumi(ctx, query)
		if err != nil {
			return nil, err
		}
		if b := bangumiSeason(list, name, premiere[:4], season); b != nil && sameAirdate(b.Date, premiere) {
			return b, nil
		}
		break
	}
	return nil, nil
}

// TVmaze dates a show by its first season. If a release folder instead
// carries the later season's year, confirm that year on the season itself.
func (c *catalogSearch) tvSeasonYear(ctx context.Context, id, season int, year string) (bool, error) {
	var rows []struct {
		Number       int
		PremiereDate string
	}
	if err := c.request(ctx, fmt.Sprintf("https://api.tvmaze.com/shows/%d/seasons", id), "", &rows); err != nil {
		return false, err
	}
	for _, row := range rows {
		if row.Number == season && strings.HasPrefix(row.PremiereDate, year) {
			return true, nil
		}
	}
	return false, nil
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
		if f.hasName(wanted) {
			if found != nil && found.ID != f.ID {
				return nil // Ambiguous dates or remakes require a manual choice.
			}
			found = &f
		}
	}
	return found
}

type matchInput struct {
	Query   string `json:"query"`
	Retry   bool   `json:"retry"`
	Refresh bool   `json:"refresh"`
	Choose  int    `json:"choose"`
	Source  string `json:"source"`
}
type matchResult struct {
	Metadata *filmInfo  `json:"metadata"`
	Offline  bool       `json:"offline"`
	Reason   string     `json:"reason,omitempty"`
	Results  []filmInfo `json:"results,omitempty"`
}

func (a *App) cinemaMatch(w http.ResponseWriter, r *http.Request) error {
	var input matchInput
	if err := decode(r, &input); err != nil {
		return err
	}
	var result matchResult
	if err := a.matchFilm(r.Context(), r.PathValue("id"), input, &result); err != nil {
		return err
	}
	writeJSON(w, 200, result)
	return nil
}
func (a *App) cachedFilm(ctx context.Context, key string) (filmMatch, error) {
	var cached filmMatch
	var raw string
	err := a.Store.DB.QueryRowContext(ctx, `SELECT payload,checked,manual FROM cinema_matches WHERE lookup=?`, key).Scan(&raw, &cached.Checked, &cached.Manual)
	if errors.Is(err, sql.ErrNoRows) || err == nil && !decodeFilm(raw, &cached) {
		return filmMatch{}, nil
	}
	return cached, err
}

func (a *App) cachedVideo(ctx context.Context, v cinemaVideo) (filmMatch, error) {
	hit, err := a.cachedFilm(ctx, v.lookup())
	if err == nil && hit.Info == nil && hit.Reason == "" && v.Series && v.Season > 1 {
		legacy, e := a.cachedFilm(ctx, v.showLookup())
		if e != nil || legacy.isShowChoice() {
			return legacy, e
		}
	}
	return hit, err
}

func (a *App) matchFilm(ctx context.Context, id string, input matchInput, result *matchResult) error {
	input.Query = strings.TrimSpace(input.Query)
	manual := input.Query != ""
	if utf8.RuneCountInString(input.Query) > 120 || strings.ContainsAny(input.Query, "\r\n") || input.Choose != 0 && !manual {
		return fail(400, "请输入有效片名")
	}
	v, f, e := a.cinemaItem(ctx, id)
	if e != nil {
		return e
	}
	if !f.Online {
		return fail(409, "该文件夹已关闭联网匹配")
	}
	return a.matchVideo(ctx, v, input, result)
}

// The caller has checked cinema membership and the folder's online setting.
func (a *App) matchVideo(ctx context.Context, v cinemaVideo, input matchInput, result *matchResult) error {
	c := &a.catalog
	manual := input.Query != ""
	key := v.lookup()
	unlock, err := c.locks.acquire(ctx, key)
	if err != nil {
		return err
	}
	defer unlock()
	cached, e := a.cachedVideo(ctx, v)
	if e != nil {
		return e
	}
	reason := cached.Reason
	send := func(info *filmInfo, offline bool) {
		if info != nil && info.Poster == "" && reason == "" {
			reason = "已匹配片名，资料源未提供海报"
		}
		result.Metadata = info
		result.Offline = offline
		result.Reason = reason
	}
	known := cached.Info != nil || cached.Reason != ""
	retryMiss := input.Retry && !cached.Manual && (cached.Info == nil || cached.Info.Poster == "")
	if !manual && !input.Refresh && cached.valid() && known && !retryMiss {
		send(cached.Info, false)
		return nil
	}
	query := v.Title
	if manual {
		query = input.Query
	}
	if utf8.RuneCountInString(query) > 120 || normalizedTitle(query) == "" {
		reason = "无法从文件名提取有效片名"
		send(nil, false)
		return nil
	}
	searchCtx, cancel := context.WithTimeout(ctx, 11*time.Second)
	defer cancel()
	results, info, reason, failed := c.searchSeason(searchCtx, query, v.Year, v.Series, manual, v.Season)
	if manual {
		if len(results) == 0 && failed {
			return fail(502, reason)
		}
		if input.Choose == 0 {
			result.Results = results
			return nil
		}
		info = nil
		for _, opt := range results {
			if opt.ID == input.Choose && opt.Source == input.Source {
				info = &opt
				reason = ""
				break
			}
		}
		if info == nil {
			return fail(409, "结果已变化，请重新搜索")
		}
	}
	if !manual && failed && (info == nil || cached.Info != nil && cached.Info.Poster != "") {
		send(cached.Info, true)
		return nil
	}
	latest, folder, e := a.cinemaItem(ctx, v.ID)
	if e != nil {
		return e
	}
	if !folder.Online || latest.lookup() != key || latest.Folder != v.Folder {
		return fail(409, "目录或片名已变化，请刷新")
	}
	payload := jsonText(info)
	if !manual && !input.Refresh && cached.Info != nil && (info == nil || info.Poster == "" && cached.Info.Poster != "") {
		send(cached.Info, false)
		return nil
	}
	if info == nil {
		payload = jsonText(map[string]string{"reason": reason})
	}
	if _, e = a.Store.DB.Exec(`INSERT INTO cinema_matches(lookup,payload,checked,manual) VALUES(?,?,?,?)
 ON CONFLICT(lookup) DO UPDATE SET payload=excluded.payload,checked=excluded.checked,manual=excluded.manual`, key, payload, now(), manual); e != nil {
		return e
	}
	send(info, false)
	return nil
}

// Try the full title before splitting bilingual release names. Keep short
// fragments (e.g. "X" in "X 战警") out of automatic searches.
func searchNames(title string) []string {
	names := []string{title}
	at, script := 0, 0
	add := func(s string) {
		s = strings.Trim(s, " \t.-_/()（）|")
		if utf8.RuneCountInString(normalizedTitle(s)) >= 2 && normalizedTitle(s) != normalizedTitle(title) {
			names = append(names, s)
		}
	}
	for i, r := range title {
		next := 0
		switch {
		case unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana):
			next = 1
		case unicode.Is(unicode.Latin, r):
			next = 2
		default:
			continue
		}
		if script != 0 && next != script {
			if i == 0 || !strings.ContainsAny(title[at:i], " \t.-_/()（）|") {
				return names[:1]
			}
			add(title[at:i])
			at = i
		}
		script = next
	}
	if at != 0 {
		add(title[at:])
	}
	if len(names) > 3 {
		return names[:1]
	}
	return names
}
func (f filmInfo) hasName(normal string) bool {
	if normalizedTitle(f.Name) == normal || normalizedTitle(f.Original) == normal {
		return true
	}
	for _, name := range f.Aliases {
		if normalizedTitle(name) == normal {
			return true
		}
	}
	return false
}

func (c *catalogSearch) search(ctx context.Context, title, year string, series, manual bool) ([]filmInfo, *filmInfo, string, bool) {
	return c.searchSeason(ctx, title, year, series, manual, 1)
}

// A numbered Bangumi subject must agree with the requested season. Never
// infer that a subject for season one is a source for all subsequent seasons.
func bangumiSeason(list []filmInfo, title, year string, season int) *filmInfo {
	var options []filmInfo
	want := normalizedTitle(title)
	spinoff := spinoffRE.FindStringSubmatch(title)
	for _, f := range list {
		if f.Platform == "电影" || f.Platform == "剧场版" || (year != "" && !strings.HasPrefix(f.Date, year)) {
			continue
		}
		for _, name := range append([]string{f.Name, f.Original}, f.Aliases...) {
			base, _, n, marked := seriesTitle(name, true)
			// Distributors often use the spin-off subtitle where the
			// catalogue uses "外传之…" or stores it as a separate alias.
			if spinoff != nil && n == season {
				subtitle := normalizedTitle(spinoff[2])
				other := spinoffRE.FindStringSubmatch(base)
				if (other != nil && normalizedTitle(other[1]) == normalizedTitle(spinoff[1]) && normalizedTitle(other[2]) == subtitle) ||
					(normalizedTitle(base) == subtitle && strings.HasPrefix(normalizedTitle(f.Name), normalizedTitle(spinoff[1]))) {
					options = append(options, f)
					break
				}
			}
			if season == 1 && normalizedTitle(name) == want ||
				marked && n == season && normalizedTitle(base) == want ||
				season > 1 && normalizedTitle(name) == want+strconv.Itoa(season) {
				options = append(options, f)
				break
			}
		}
	}
	if len(options) == 1 {
		return &options[0]
	}
	return nil
}

func (c *catalogSearch) searchSeason(ctx context.Context, title, year string, series, manual bool, season int) ([]filmInfo, *filmInfo, string, bool) {
	names := searchNames(title)
	results := []filmInfo{}
	var best *filmInfo
	var problems []string
	seen := map[string]bool{}
	failed := map[string]bool{}
	report := func(source string, err error) {
		if failed[source] {
			return
		}
		failed[source] = true
		msg := "连接失败"
		if strings.Contains(err.Error(), "429") {
			msg = "请求过于频繁"
		} else if errors.Is(err, context.DeadlineExceeded) {
			msg = "请求超时"
		} else if strings.HasPrefix(err.Error(), "catalog HTTP ") {
			msg = strings.TrimPrefix(err.Error(), "catalog ")
		}
		problems = append(problems, source+" "+msg)
	}
	merge := func(list []filmInfo) {
		for _, f := range list {
			key := fmt.Sprintf("%s/%d", f.Source, f.ID)
			if !seen[key] {
				results = append(results, f)
				seen[key] = true
			}
		}
	}
	// Only accept a unique exact title or a provider-confirmed alias. Never
	// promote an approximate search hit simply because it ranked first.
	choose := func(list []filmInfo, name string) {
		if f := exactFilm(list, name, year); f != nil && (best == nil || best.Poster == "" && f.Poster != "") {
			best = f
		}
	}
	for _, q := range names {
		keyword := q
		if spinoff := spinoffRE.FindStringSubmatch(q); !manual && series && spinoff != nil {
			keyword = spinoff[1]
		} else if !manual && series && season > 1 {
			if strings.ContainsFunc(q, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
				keyword += strconv.Itoa(season)
			} else {
				keyword += " Season " + strconv.Itoa(season)
			}
		} else if !manual && !series && strings.HasSuffix(q, "大电影") && q != "大电影" {
			keyword = strings.TrimSuffix(q, "大电影")
		}
		list, err := c.bangumi(ctx, keyword)
		if err != nil {
			report("Bangumi", err)
			break
		}
		merge(list)
		if series && !manual {
			if f := bangumiSeason(list, q, year, season); f != nil && (best == nil || best.Poster == "") {
				best = f
			}
		} else if keyword != q {
			var movies []filmInfo
			for _, f := range list {
				if f.Platform == "电影" || f.Platform == "剧场版" {
					movies = append(movies, f)
				}
			}
			choose(movies, keyword)
			choose(list, q)
		} else {
			choose(list, q)
		}
		if !manual && best != nil && best.Poster != "" {
			return results, best, "", false
		}
	}
	if series {
		budget := 3
		for _, q := range names {
			list, err := c.tvmaze(ctx, q)
			if err != nil {
				report("TVmaze", err)
				break
			}
			if !manual && exactFilm(list, q, year) == nil {
				for i, f := range list {
					if budget == 0 {
						break
					}
					if f.hasName(normalizedTitle(q)) || (year != "" && !strings.HasPrefix(f.Date, year) && (season <= 1 || f.Date > year)) {
						continue
					}
					budget--
					if err := c.tvAliases(ctx, &list[i]); err != nil {
						report("TVmaze 别名", err)
						break
					}
				}
			}
			merge(list)
			choose(list, q)
			if !manual && season > 1 && year != "" && best == nil {
				if candidate := exactFilm(list, q, ""); candidate != nil && candidate.Date < year {
					if ok, e := c.tvSeasonYear(ctx, candidate.ID, season, year); e != nil {
						report("TVmaze", e)
					} else if ok {
						best = candidate
					}
				}
			}
			if best != nil && best.Poster != "" && !manual {
				break
			}
		}
	}
	if !manual && season == 1 && best != nil && best.Source == "TVmaze" && !failed["Bangumi"] && (!chineseText(best.Name) || !chineseText(best.Summary)) {
		extra, cancel := context.WithTimeout(ctx, 3*time.Second)
		local, _ := c.localizedSubject(extra, best, season, best.Date)
		cancel()
		if local != nil && (chineseText(local.Name) || chineseText(local.Summary)) {
			merge([]filmInfo{*local})
			if local.Poster == "" {
				local.Poster = best.Poster
			}
			if local.Summary == "" || (!chineseText(local.Summary) && chineseText(best.Summary)) {
				local.Summary = best.Summary
			}
			if !chineseText(local.Name) && chineseText(best.Name) {
				local.Name = best.Name
			}
			best = local
		}
	}
	if best != nil && best.Poster != "" {
		return results, best, "", false
	}
	if len(problems) > 0 {
		return results, best, strings.Join(problems, "，"), true
	}
	reason := "资料源没有找到这部影片"
	if best != nil {
		reason = "已匹配片名，资料源未提供海报"
	} else if len(results) > 0 {
		reason = "找到相近结果，但片名或别名不完全一致"
		for _, q := range names {
			for _, f := range results {
				if f.hasName(normalizedTitle(q)) {
					if year != "" && !strings.HasPrefix(f.Date, year) {
						reason = "候选条目的年份与 " + year + " 不符"
					} else {
						reason = "存在多个同名条目，请手动选择"
					}
				}
			}
		}
	}
	return results, best, reason, false
}
