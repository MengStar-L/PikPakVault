package vault

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"
)

type episodeInfo struct {
	Name     string `json:"name,omitempty"`
	Original string `json:"original,omitempty"`
	Summary  string `json:"summary,omitempty"`
	Date     string `json:"date,omitempty"`
	Still    string `json:"still,omitempty"`
	Duration int    `json:"duration,omitempty"`
}

type episodeList map[int]episodeInfo
type episodeCache struct {
	items   episodeList
	expires time.Time
}

// Episode maps are immutable after publication. Scope them to the actual
// catalogue selection, so a manual rematch immediately selects a new map.
func episodeKey(f *filmInfo, season int) string {
	return fmt.Sprintf("episodes/%s/%d/%d", f.Source, f.ID, season)
}

func (c *catalogSearch) cachedEpisodes(key string) (episodeList, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.episodes[key]
	return entry.items, ok && time.Now().Before(entry.expires)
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
	items := episodeList{}
	var incomplete bool
	if f.Source == "Bangumi" {
		incomplete = c.bangumiEpisodes(ctx, f.ID, items) != nil
	}
	// Bangumi subjects have localized episode names but no stills. Only
	// merge a TVmaze show when its identity and episode order are verified.
	tv, err := c.tvEpisodes(ctx, f, season)
	incomplete = incomplete || err != nil
	hasPrimary := len(items) > 0
	for number, other := range tv {
		ep, found := items[number]
		if hasPrimary && !found {
			continue
		}
		if !sameAirdate(ep.Date, other.Date) {
			continue
		}
		if ep.Name == "" {
			ep.Name = other.Name
		}
		if ep.Summary == "" {
			ep.Summary = other.Summary
		}
		if ep.Date == "" {
			ep.Date = other.Date
		}
		if ep.Duration == 0 {
			ep.Duration = other.Duration
		}
		ep.Still = other.Still
		items[number] = ep
	}
	if incomplete {
		for n, old := range previous {
			if ep, exists := items[n]; !exists {
				items[n] = old
			} else if ep.Still == "" && sameAirdate(ep.Date, old.Date) {
				ep.Still = old.Still
				items[n] = ep
			}
		}
	}
	if ctx.Err() != nil && len(items) == 0 {
		return items
	}
	ttl := 6 * time.Hour
	if incomplete || len(items) == 0 {
		ttl = 5 * time.Minute
	}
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
	c.episodes[key] = episodeCache{items, time.Now().Add(ttl)}
	return items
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
			out[int(n)] = episodeInfo{Name: info.Name, Original: row.Name, Summary: info.Summary, Date: row.Airdate, Duration: max(0, row.Duration)}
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
	ctx, cancel := context.WithTimeout(r.Context(), 9*time.Second)
	defer cancel()
	items := a.catalog.seasonEpisodes(ctx, cached.Info, v.Season)
	if items == nil {
		items = episodeList{}
	}
	writeJSON(w, 200, items)
	return nil
}
