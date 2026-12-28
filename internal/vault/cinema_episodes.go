package vault

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
)

type episodeInfo struct {
	Name       string `json:"name,omitempty"`
	Original   string `json:"original,omitempty"`
	Summary    string `json:"summary,omitempty"`
	Date       string `json:"date,omitempty"`
	Still      string `json:"still,omitempty"`
	Duration   int    `json:"duration,omitempty"`
	WikiPage   int    `json:"wiki_page,omitempty"`
	AnimeID    int    `json:"anime_id,omitempty"`
	Translated bool   `json:"translated,omitempty"`
}

type episodeList map[int]episodeInfo
type episodeCache struct {
	items      episodeList
	expires    time.Time
	incomplete bool
}

func (c *catalogSearch) cacheEpisodeMemory(key string, items episodeList, incomplete bool, ttl time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.episodes == nil {
		c.episodes = make(map[string]episodeCache)
	}
	if len(c.episodes) >= 128 {
		var oldest string
		for k, e := range c.episodes {
			if oldest == "" || e.expires.Before(c.episodes[oldest].expires) {
				oldest = k
			}
		}
		delete(c.episodes, oldest)
	}
	c.episodes[key] = episodeCache{items: items, expires: time.Now().Add(ttl), incomplete: incomplete}
}

// Episode maps are immutable after publication. Scope them to the actual
// catalogue selection, so a manual rematch immediately selects a new map.
func episodeKey(f *filmInfo, season int) string {
	return fmt.Sprintf("episodes/%s/%d/%d", f.Source, f.ID, season)
}

func (c *catalogSearch) cachedEpisodes(key string) (episodeList, bool) {
	c.mu.Lock()
	entry, ok := c.episodes[key]
	c.mu.Unlock()
	if ok && time.Now().Before(entry.expires) {
		return entry.items, true
	}
	if ok {
		return entry.items, false
	}
	if c.store == nil {
		return nil, false
	}
	var payload string
	var expires int64
	var incomplete bool
	if c.store.DB.QueryRow(`SELECT payload,expires,incomplete FROM cinema_episode_cache WHERE season=?`, key).Scan(&payload, &expires, &incomplete) != nil || expires <= time.Now().Unix() {
		return nil, false
	}
	var items episodeList
	if json.Unmarshal([]byte(payload), &items) != nil {
		return nil, false
	}
	c.cacheEpisodeMemory(key, items, incomplete, time.Until(time.Unix(expires, 0)))
	return items, true
}

func (c *catalogSearch) seasonEpisodes(ctx context.Context, f *filmInfo, season int) episodeList {
	if f == nil || season < 1 || f.ID <= 0 {
		return nil
	}
	key := episodeKey(f, season)
	if items, ok := c.cachedEpisodes(key); ok {
		return items
	}
	unlock, err := c.locks.acquire(ctx, key)
	if err != nil {
		return nil
	}
	defer unlock()
	previous, ok := c.cachedEpisodes(key)
	if ok {
		return previous
	}
	items, incomplete := c.lookupEpisodes(ctx, *f, season)
	if incomplete || needsChinese(items) {
		// An empty HTML search or a transient change in the provider's
		// markup can lose a good translation even on a successful HTTP 200.
		mergeEpisodes(items, previous, !incomplete && len(items) > 0)
	}
	if ctx.Err() != nil && len(items) == 0 {
		return items
	}
	ttl := 6 * time.Hour
	if incomplete || len(items) == 0 {
		ttl = 5 * time.Minute
	} else if needsChinese(items) {
		ttl = 30 * time.Minute
	}
	c.cacheEpisodeMemory(key, items, incomplete, ttl)
	if c.store != nil {
		if payload, err := json.Marshal(items); err == nil {
			_, _ = c.store.DB.Exec(`INSERT INTO cinema_episode_cache(season,payload,expires,incomplete) VALUES(?,?,?,?) ON CONFLICT(season) DO UPDATE SET payload=excluded.payload,expires=excluded.expires,incomplete=excluded.incomplete`, key, payload, time.Now().Add(ttl).Unix(), incomplete)
		}
	}
	return items
}

// Keep the selected source's episode order. Text, artwork and technical
// fields are independent: a translated title need not include a synopsis.
func mergeEpisodes(items, extra episodeList, restrict bool) {
	for n, other := range extra {
		ep, found := items[n]
		if (restrict && !found) || !sameAirdate(ep.Date, other.Date) {
			continue
		}
		oldName, oldSummary := ep.Name, ep.Summary
		if ep.Name == "" || (!chineseText(ep.Name) && chineseText(other.Name)) {
			ep.Name = other.Name
			ep.Original = cmp.Or(ep.Original, other.Original, oldName)
		}
		if ep.Summary == "" || (!chineseText(ep.Summary) && chineseText(other.Summary)) {
			ep.Summary = other.Summary
		}
		if ep.Name != oldName || ep.Summary != oldSummary {
			ep.WikiPage = cmp.Or(other.WikiPage, ep.WikiPage)
			ep.AnimeID = cmp.Or(other.AnimeID, ep.AnimeID)
		}
		ep.Date = cmp.Or(ep.Date, other.Date)
		ep.Duration = cmp.Or(ep.Duration, other.Duration)
		ep.Still = cmp.Or(ep.Still, other.Still)
		items[n] = ep
	}
}

func needsChinese(items episodeList) bool {
	for _, ep := range items {
		if !chineseText(ep.Name) || !chineseText(ep.Summary) {
			return true
		}
	}
	return len(items) == 0
}

func (c *catalogSearch) lookupEpisodes(ctx context.Context, f filmInfo, season int) (episodeList, bool) {
	items := episodeList{}
	premiere := f.Date
	var incomplete, restrict bool
	// Reserve part of the web and Jellyfin deadlines for Chinese sources
	// even if multiple requests to a primary catalogue stall.
	primary, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	isAnime := func() bool {
		return japaneseText(f.Original) || japaneseText(f.Name) || f.Platform == "TV" || slices.ContainsFunc(f.Aliases, japaneseText)
	}
	var supplement episodeList
	if f.Source == "Bangumi" {
		// TVmaze may need several requests for aliases and artwork. Start
		// Chinese lookup as soon as Bangumi returns, without waiting for it.
		var tv episodeList
		done := make(chan error, 1)
		go func() {
			var err error
			tv, err = c.tvEpisodes(primary, &f, season)
			done <- err
		}()
		bgmErr := c.bangumiEpisodes(primary, f.ID, items)
		if isAnime() && needsChinese(items) && ctx.Err() == nil {
			var err error
			supplement, err = c.animeEpisodes(ctx, f, premiere)
			incomplete = err != nil
		}
		tvErr := <-done
		incomplete = incomplete || bgmErr != nil || tvErr != nil
		restrict = len(items) > 0 && bgmErr == nil
		mergeEpisodes(items, tv, restrict)
	} else {
		tv, err := c.tvEpisodes(primary, &f, season)
		incomplete = err != nil
		mergeEpisodes(items, tv, false)
		restrict = len(tv) > 0
		if season > 1 || premiere == "" {
			premiere = items[1].Date
		}
		if needsChinese(items) {
			local, err := c.localizedSubject(primary, &f, season, premiere)
			incomplete = incomplete || err != nil
			if local != nil {
				f = *local
				bgm := episodeList{}
				err = c.bangumiEpisodes(primary, f.ID, bgm)
				incomplete = incomplete || err != nil
				mergeEpisodes(items, bgm, restrict)
			}
		}
		if isAnime() && needsChinese(items) && ctx.Err() == nil {
			supplement, err = c.animeEpisodes(ctx, f, premiere)
			incomplete = incomplete || err != nil
		}
	}
	mergeEpisodes(items, supplement, restrict)
	if needsChinese(items) && ctx.Err() == nil {
		local, err := c.wikiEpisodes(ctx, f, season, premiere)
		incomplete = incomplete || err != nil
		mergeEpisodes(items, local, restrict)
	}
	return items, incomplete || ctx.Err() != nil
}

func sameAirdate(a, b string) bool {
	if a == "" || b == "" {
		return true
	}
	first, e1 := time.Parse(time.DateOnly, a)
	second, e2 := time.Parse(time.DateOnly, b)
	return e1 == nil && e2 == nil && first.Sub(second).Abs() <= 24*time.Hour
}

func (c *catalogSearch) bangumiEpisodes(ctx context.Context, id int, out episodeList) error {
	for offset := 0; offset < 2000; {
		var page struct {
			Total int
			Data  []struct {
				Name, Desc, Airdate string
				NameCN              string `json:"name_cn"`
				Duration            int    `json:"duration_seconds"`
				Type                int
				Ep, Sort            float64
			}
		}
		endpoint := fmt.Sprintf("https://api.bgm.tv/v0/episodes?subject_id=%d&type=0&limit=100&offset=%d", id, offset)
		if err := c.request(ctx, endpoint, "", &page); err != nil {
			return err
		}
		for _, row := range page.Data {
			n := row.Ep
			if n == 0 {
				n = row.Sort
			}
			if row.Type != 0 || n < 1 || n > 9999 || n != float64(int(n)) || row.Sort != float64(int(row.Sort)) {
				continue
			}
			info := cleanFilm(filmInfo{Name: row.NameCN, Original: row.Name, Summary: row.Desc})
			out[int(n)] = episodeInfo{Name: info.Name, Original: info.Original, Summary: info.Summary, Date: row.Airdate, Duration: max(0, row.Duration)}
		}
		offset += len(page.Data)
		if len(page.Data) == 0 || offset >= page.Total {
			break
		}
	}
	return nil
}

func (c *catalogSearch) tvBridge(ctx context.Context, f *filmInfo, season int) (int, error) {
	if f.Source == "TVmaze" {
		return f.ID, nil
	}
	if _, err := time.Parse(time.DateOnly, f.Date); err != nil {
		return 0, nil
	}
	title := f.Original
	if title == "" {
		title = f.Name
	}
	if season > 1 {
		if base, _, n, marked := seriesTitle(title, true); marked && n == season && base != "" {
			title = base
		}
	}
	if normalizedTitle(title) == "" || len([]rune(title)) > 120 {
		return 0, nil
	}
	candidates, err := c.tvmaze(ctx, title)
	if err != nil {
		return 0, err
	}
	id, budget := 0, 3
	for _, candidate := range candidates {
		if season == 1 && !strings.HasPrefix(candidate.Date, f.Date[:4]) {
			continue
		}
		if !candidate.hasName(normalizedTitle(title)) {
			if budget <= 0 {
				return 0, nil
			}
			budget--
			if err = c.tvAliases(ctx, &candidate); err != nil {
				return 0, err
			}
			if !candidate.hasName(normalizedTitle(title)) {
				continue
			}
		}
		if id != 0 && id != candidate.ID {
			return 0, nil
		}
		id = candidate.ID
	}
	return id, nil
}

func (c *catalogSearch) tvEpisodes(ctx context.Context, f *filmInfo, season int) (episodeList, error) {
	id, err := c.tvBridge(ctx, f, season)
	if err != nil || id == 0 {
		return nil, err
	}
	var rows []struct {
		Season, Number, Runtime int
		Name, Summary, Airdate  string
		Image                   struct{ Medium, Original string }
	}
	if err = c.request(ctx, fmt.Sprintf("https://api.tvmaze.com/shows/%d/episodes", id), "", &rows); err != nil {
		return nil, err
	}
	out := episodeList{}
	for _, row := range rows {
		if row.Season != season || row.Number <= 0 {
			continue
		}
		still := safePoster(row.Image.Medium)
		if still == "" {
			still = safePoster(row.Image.Original)
		}
		out[row.Number] = episodeInfo{Name: row.Name, Summary: cleanFilm(filmInfo{Summary: row.Summary}).Summary,
			Date: row.Airdate, Duration: max(row.Runtime, 0) * 60, Still: still}
	}
	if f.Source == "Bangumi" && (out[1].Date == "" || !sameAirdate(f.Date, out[1].Date)) {
		return nil, nil
	}
	return out, nil
}

func (a *App) cinemaEpisodes(w http.ResponseWriter, r *http.Request) error {
	v, folder, err := a.cinemaItem(r.Context(), r.PathValue("id"))
	if err != nil {
		return err
	}
	if !folder.Online || !v.Series {
		return fail(409, "当前影片未启用分集匹配")
	}
	cached, err := a.cachedVideo(r.Context(), v)
	if err != nil {
		return err
	}
	refresh := r.Method == http.MethodPost
	if refresh && cached.Info != nil {
		key := episodeKey(cached.Info, v.Season)
		a.catalog.mu.Lock()
		if entry, ok := a.catalog.episodes[key]; ok {
			entry.expires = time.Time{}
			a.catalog.episodes[key] = entry
		}
		a.catalog.mu.Unlock()
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	items := a.catalog.seasonEpisodes(ctx, cached.Info, v.Season)
	if items == nil {
		items = episodeList{}
	}
	result := a.localizeEpisodes(cached.Info, v.Season, items, true, refresh)
	if r.URL.Query().Get("detail") == "1" {
		if cached.Info != nil && (result.Notice == missingChineseNotice || len(items) == 0) {
			a.catalog.mu.Lock()
			partial := a.catalog.episodes[episodeKey(cached.Info, v.Season)].incomplete
			a.catalog.mu.Unlock()
			if partial || ctx.Err() != nil {
				result.Notice = "部分资料源暂时不可用，可稍后重试"
			}
		}
		writeJSON(w, 200, result)
	} else {
		writeJSON(w, 200, result.Episodes)
	}
	return nil
}
