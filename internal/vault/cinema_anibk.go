package vault

import (
	"context"
	"io"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/html"
)

func (c *catalogSearch) catalogPage(ctx context.Context, endpoint string) (*html.Node, error) {
	var page *html.Node
	err := c.fetch(ctx, endpoint, "", "text/html", func(r io.Reader) error {
		var err error
		page, err = html.Parse(r)
		return err
	})
	return page, err
}

func catalogAttr(node *html.Node, key string) string {
	for _, a := range node.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}

var (
	animePath  = regexp.MustCompile(`^/bk/([1-9][0-9]{0,8})$`)
	animeTitle = regexp.MustCompile(`^第([0-9]{1,4})话\s*(.*)$`)
)

// Read a single season page, not one page per episode. No external links or
// images from the returned HTML are followed. Validate even a unique result.
func (c *catalogSearch) animeEpisodes(ctx context.Context, f filmInfo, premiere string) (episodeList, error) {
	if _, err := time.Parse(time.DateOnly, premiere); err != nil {
		return nil, nil
	}
	title := f.Name
	if !chineseText(title) {
		for _, alias := range append([]string{f.Original}, f.Aliases...) {
			if japaneseText(alias) {
				title = alias
				break
			}
		}
	}
	if normalizedTitle(title) == "" || utf8.RuneCountInString(title) > 120 {
		return nil, nil
	}
	const site = "https://www.anibk.com"
	results, err := c.catalogPage(ctx, site+"/list/---------?kw="+url.QueryEscape(title))
	if err != nil {
		return nil, err
	}
	id := 0
	for row := range results.Descendants() {
		if !catalogClass(row, "vsub-text") {
			continue
		}
		candidate, dated := 0, false
		for a := range row.Descendants() {
			if a.Data != "a" {
				continue
			}
			if catalogClass(a, "title") {
				if match := animePath.FindStringSubmatch(catalogAttr(a, "href")); match != nil {
					candidate, _ = strconv.Atoi(match[1])
				}
			} else if date := catalogText(a); date != "" && sameAirdate(premiere, date) {
				dated = true
			}
		}
		if dated && candidate > 0 {
			if id != 0 && id != candidate {
				return nil, nil
			}
			id = candidate
		}
	}
	if id == 0 {
		return nil, nil
	}
	doc, err := c.catalogPage(ctx, site+"/bk/"+strconv.Itoa(id))
	if err != nil {
		return nil, err
	}
	var verified bool
	items := episodeList{}
	for row := range doc.Descendants() {
		switch {
		case catalogClass(row, "bkir-title"), row.Data == "span" && catalogClass(row, "v") && strings.Contains(catalogText(row.Parent), "名称"):
			name := normalizedTitle(catalogText(row))
			if name != "" && f.hasName(name) {
				verified = true
			}
		case catalogClass(row, "ep-sub2"):
			ep := episodeInfo{AnimeID: id}
			n := 0
			for node := range row.Descendants() {
				switch {
				case catalogClass(node, "ep-title"):
					if match := animeTitle.FindStringSubmatch(catalogText(node)); match != nil {
						n, _ = strconv.Atoi(match[1])
						ep.Name = strings.TrimSpace(match[2])
					}
				case catalogClass(node, "ep-premi"):
					ep.Date = catalogText(node)
				case catalogClass(node, "ep-desc"):
					if s := catalogText(node); chineseText(s) {
						ep.Summary = cleanFilm(filmInfo{Summary: s}).Summary
					}
				}
			}
			if n == 0 || utf8.RuneCountInString(ep.Name) > 180 {
				continue
			}
			if _, dup := items[n]; dup {
				return nil, nil
			}
			items[n] = ep
		}
	}
	if !verified || items[1].Date == "" || !sameAirdate(items[1].Date, premiere) {
		return nil, nil
	}
	return items, nil
}
