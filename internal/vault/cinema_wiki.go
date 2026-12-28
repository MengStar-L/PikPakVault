package vault

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/html"
)

// Only use public names returned by a catalogue, never filenames or paths.
// A season-specific page can have a different title from its parent series.
func (c *catalogSearch) wikiEpisodes(ctx context.Context, f filmInfo, season int, premiere string) (episodeList, error) {
	if _, err := time.Parse(time.DateOnly, premiere); err != nil || season < 1 || season > 99 {
		return nil, nil
	}
	title := f.Name
	if !chineseText(title) || utf8.RuneCountInString(title) > 120 || strings.ContainsAny(title, "/:#|\\") {
		return nil, nil
	}
	if base, _, n, marked := seriesTitle(title, true); marked && n == season && base != "" {
		title = base
	}
	pages := []string{title + " (第" + seasonNumeral(season) + "季)", title}
	if japaneseText(f.Original) || f.Platform == "TV" {
		pages[0] = title + " (动画)"
	}
	for _, page := range pages {
		params := url.Values{
			"action": {"parse"}, "format": {"json"}, "formatversion": {"2"},
			"variant": {"zh-cn"}, "prop": {"text"}, "page": {page},
		}
		var result struct {
			Error struct{ Code string }
			Parse struct {
				PageID      int
				Title, Text string
			}
		}
		if err := c.request(ctx, "https://zh.wikipedia.org/w/api.php?"+params.Encode(), "", &result); err != nil {
			return nil, err
		}
		if result.Error.Code == "missingtitle" {
			continue
		}
		data := result.Parse
		if result.Error.Code != "" || data.PageID < 1 {
			return nil, errors.New("invalid episode page")
		}
		if normalizedTitle(data.Title) != normalizedTitle(page) {
			continue
		}
		if list := wikiTable(data.Text, data.PageID, season, premiere); len(list) > 0 {
			return list, nil
		}
	}
	return nil, nil
}

func seasonNumeral(n int) string {
	digits := []rune("零一二三四五六七八九")
	if n < 10 {
		return string(digits[n])
	}
	s := "十"
	if n >= 20 {
		s = string(digits[n/10]) + s
	}
	if n%10 != 0 {
		s += string(digits[n%10])
	}
	return s
}

func catalogClass(node *html.Node, class string) bool {
	for _, a := range node.Attr {
		if a.Key == "class" && slices.Contains(strings.Fields(a.Val), class) {
			return true
		}
	}
	return false
}

// Convert only visible text. In bilingual titles the original is in a
// separate small/lang element. An hr can separate two combined episodes.
func catalogText(node *html.Node) string {
	var b strings.Builder
	var visit func(*html.Node)
	visit = func(n *html.Node) {
		if n.Type == html.TextNode {
			b.WriteString(n.Data)
			return
		}
		if n.Type != html.ElementNode {
			return
		}
		switch n.Data {
		case "sup", "script", "style", "small", "table", "rt", "rp":
			return
		case "hr", "br", "li", "p":
			b.WriteByte(' ')
		}
		for _, a := range n.Attr {
			if (a.Key == "lang" && !strings.HasPrefix(a.Val, "zh")) ||
				(a.Key == "style" && strings.Contains(strings.ReplaceAll(a.Val, " ", ""), "display:none")) {
				return
			}
		}
		for child := range n.ChildNodes() {
			visit(child)
		}
	}
	visit(node)
	return strings.Join(strings.Fields(b.String()), " ")
}

var (
	wikiNumber = regexp.MustCompile(`^第?([0-9零〇一二两三四五六七八九十百]{1,6})[集话話回]?$`)
	wikiSeason = regexp.MustCompile(`^第([0-9一二三四五六七八九十]{1,3})季$`)
	wikiDate   = regexp.MustCompile(`^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日`)
)

func wikiNumbers(s string) []int {
	var numbers []int
	for _, part := range strings.Fields(s) {
		m := wikiNumber.FindStringSubmatch(part)
		if m == nil {
			return nil
		}
		n := seriesNumber(m[1])
		if n < 1 || n > 9999 || len(numbers) > 0 && n != numbers[len(numbers)-1]+1 {
			return nil
		}
		numbers = append(numbers, n)
	}
	return numbers
}

func wikiTable(raw string, pageID, season int, premiere string) episodeList {
	doc, err := html.Parse(strings.NewReader(raw))
	if err != nil {
		return nil
	}
	var match episodeList
	for table := range doc.Descendants() {
		if table.Data != "table" || !catalogClass(table, "wikiepisodetable") {
			continue
		}
		list := wikiRows(table, pageID, season)
		if list[1].Date == "" || !sameAirdate(list[1].Date, premiere) {
			continue
		}
		if match != nil {
			return nil // Ambiguous order, e.g. broadcast and streaming versions.
		}
		match = list
	}
	return match
}

func wikiRows(table *html.Node, pageID, season int) episodeList {
	out := episodeList{}
	num, title := -1, -1
	var previous []int
	var year string
	active := true
	for row := range table.Descendants() {
		if row.Data != "tr" || row.Parent.Parent != table {
			continue
		}
		var cells []*html.Node
		for node := range row.ChildNodes() {
			if node.Data == "th" || node.Data == "td" {
				cells = append(cells, node)
			}
		}
		if len(cells) == 1 {
			s := catalogText(cells[0])
			if m := wikiSeason.FindStringSubmatch(s); m != nil {
				active = seriesNumber(m[1]) == season
			} else if catalogClass(cells[0], "description") && chineseText(s) {
				for _, n := range previous {
					ep := out[n]
					ep.Summary = cleanFilm(filmInfo{Summary: s}).Summary
					out[n] = ep
				}
			}
			previous = nil
			continue
		}
		previous = nil
		if title < 0 {
			for i, cell := range cells {
				switch normalizedTitle(catalogText(cell)) {
				case "集数", "集数季", "季集数", "话数", "集号", "集次":
					num = i
				case "标题", "集名", "中文标题":
					title = i
				}
			}
			continue
		}
		if !active || num < 0 || len(cells) <= max(num, title) {
			continue
		}
		numbers := wikiNumbers(catalogText(cells[num]))
		name := catalogText(cells[title])
		if len(numbers) == 0 || normalizedTitle(name) == "" || utf8.RuneCountInString(name) > 180 || name == "待定" {
			continue
		}
		date := ""
		if m := wikiDate.FindStringSubmatch(strings.ReplaceAll(catalogText(cells[len(cells)-1]), " ", "")); m != nil {
			if m[1] != "" {
				year = m[1]
			}
			month, _ := strconv.Atoi(m[2])
			day, _ := strconv.Atoi(m[3])
			d := fmt.Sprintf("%s-%02d-%02d", year, month, day)
			if _, err := time.Parse(time.DateOnly, d); err == nil {
				date = d
			}
		}
		for _, n := range numbers {
			if _, dup := out[n]; dup {
				return nil
			}
			out[n] = episodeInfo{Name: name, Date: date, WikiPage: pageID}
		}
		previous = numbers
	}
	return out
}
