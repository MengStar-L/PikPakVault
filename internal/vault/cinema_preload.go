package vault

import (
	"context"
	"time"
)

// Preloading runs outside HTTP requests and uses one metadata lane.
func (a *App) restartCinemaPreload() {
	a.cinemaMu.Lock()
	ctx := a.cinemaContext
	a.cinemaRunID++
	runID := a.cinemaRunID
	if a.cinemaCancel != nil {
		a.cinemaCancel()
		a.cinemaCancel = nil
	}
	if a.cinemaPreloadEnabled() && ctx != nil {
		ctx, cancel := context.WithCancel(ctx)
		a.cinemaCancel = cancel
		go a.cinemaPreload(ctx, runID)
	}
	a.cinemaMu.Unlock()
}

func (a *App) startCinemaPreload(ctx context.Context) {
	if !a.cinemaPreloadEnabled() {
		return
	}
	a.cinemaMu.Lock()
	a.cinemaContext = ctx
	a.cinemaRunID++
	runID := a.cinemaRunID
	if a.cinemaCancel == nil {
		runCtx, cancel := context.WithCancel(ctx)
		a.cinemaCancel = cancel
		go a.cinemaPreload(runCtx, runID)
	}
	a.cinemaMu.Unlock()
}

func (a *App) cinemaPreload(ctx context.Context, runID uint64) {
	defer func() {
		a.cinemaMu.Lock()
		if a.cinemaRunID == runID {
			a.cinemaCancel = nil
			a.cinemaContext = nil
		}
		a.cinemaMu.Unlock()
	}()
	a.preloadCinemaSeason(ctx)
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-a.Store.cinemaWakeSignal():
		}
		a.preloadCinemaSeason(ctx)
	}
}

func (a *App) preloadCinemaSeason(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	lib, err := a.cinemaLibrary(ctx)
	if err != nil {
		return
	}
	seen := map[string]bool{}
	for _, v := range lib.Items {
		var f *filmInfo
		if !v.Matched {
			var result matchResult
			if a.matchVideo(ctx, v, matchInput{}, &result) != nil || result.Metadata == nil {
				continue
			}
			v.LookupKey = v.lookup()
			f = result.Metadata
		}
		if v.LookupKey == "" {
			continue
		}
		if seen[v.LookupKey] {
			continue
		}
		if f == nil {
			f = lib.Metadata[v.LookupKey]
		}
		if f == nil {
			continue
		}
		seen[v.LookupKey] = true
		// Movies have no season list. Warm their poster cache directly.
		if !v.Series {
			a.jfPoster(ctx, f.Poster)
			continue
		}
		items := a.catalog.seasonEpisodes(ctx, f, v.Season)
		if len(items) > 0 {
			a.localizeEpisodes(f, v.Season, items, true, false)
			// Stills are immutable catalogue URLs, so the normal artwork cache
			// can be warmed without touching the user's files or playback links.
			for _, ep := range items {
				if ep.Still != "" {
					a.jfPoster(ctx, ep.Still)
				}
				if ctx.Err() != nil {
					return
				}
			}
		}
		if ctx.Err() != nil {
			return
		}
	}
}
