// Package words splits and compares database identifiers.
package words

import (
	"strings"
	"unicode"
)

// Split breaks an identifier into lower-case words: "orderItemID" and
// "order_item_id" both give order, item, id.
func Split(name string) []string {
	var (
		out []string
		cur []rune
	)
	flush := func() {
		if len(cur) > 0 {
			out = append(out, strings.ToLower(string(cur)))
			cur = cur[:0]
		}
	}
	rs := []rune(name)
	for i, r := range rs {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			flush()
			continue
		}
		if unicode.IsUpper(r) && i > 0 {
			afterLower := unicode.IsLower(rs[i-1]) || unicode.IsDigit(rs[i-1])
			endOfAcronym := unicode.IsUpper(rs[i-1]) && i+1 < len(rs) && unicode.IsLower(rs[i+1])
			if afterLower || endOfAcronym {
				flush()
			}
		}
		cur = append(cur, r)
	}
	flush()
	return out
}

var irregular = map[string]string{
	"people": "person", "children": "child", "indices": "index", "statuses": "status",
	"addresses": "address", "data": "data", "news": "news", "series": "series",
}

// Singular gives the singular of an English word. It only has to agree with itself:
// both sides of every comparison go through it.
func Singular(w string) string {
	if s, ok := irregular[w]; ok {
		return s
	}
	switch {
	case len(w) > 4 && strings.HasSuffix(w, "ies"):
		return w[:len(w)-3] + "y"
	case strings.HasSuffix(w, "sses"), strings.HasSuffix(w, "shes"),
		strings.HasSuffix(w, "ches"), strings.HasSuffix(w, "xes"):
		return w[:len(w)-2]
	case len(w) > 3 && strings.HasSuffix(w, "s") && !strings.HasSuffix(w, "ss") &&
		!strings.HasSuffix(w, "us") && !strings.HasSuffix(w, "is"):
		return w[:len(w)-1]
	}
	return w
}

// Key joins the words of a name with every word singular, for comparing names.
func Key(parts []string) string {
	out := make([]string, len(parts))
	for i, p := range parts {
		out[i] = Singular(p)
	}
	return strings.Join(out, "_")
}
