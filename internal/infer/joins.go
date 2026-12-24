package infer

import "strings"

// join is one "a.x = b.y" comparison found in SQL text.
type join struct {
	leftTable, leftColumn   string
	rightTable, rightColumn string
}

type token struct {
	text  string
	ident bool // A name or keyword, already unquoted.
	quote bool // It was quoted, so it is never a keyword.
}

// lex splits SQL into names and punctuation, dropping comments and literals.
func lex(sql string) []token {
	var out []token
	for i := 0; i < len(sql); {
		c := sql[i]
		switch {
		case strings.HasPrefix(sql[i:], "--"):
			end := strings.IndexByte(sql[i:], '\n')
			if end < 0 {
				return out
			}
			i += end
		case strings.HasPrefix(sql[i:], "/*"):
			end := strings.Index(sql[i:], "*/")
			if end < 0 {
				return out
			}
			i += end + 2
		case c == '\'':
			for i++; i < len(sql); i++ {
				if sql[i] == '\'' {
					if i+1 < len(sql) && sql[i+1] == '\'' {
						i++
						continue
					}
					break
				}
			}
			i++
			out = append(out, token{text: "'"})
		case c == '"':
			end := strings.IndexByte(sql[i+1:], '"')
			if end < 0 {
				return out
			}
			out = append(out, token{text: sql[i+1 : i+1+end], ident: true, quote: true})
			i += end + 2
		case isWord(c):
			start := i
			for i < len(sql) && isWord(sql[i]) {
				i++
			}
			out = append(out, token{text: strings.ToLower(sql[start:i]), ident: true})
		case c == ' ' || c == '\t' || c == '\n' || c == '\r':
			i++
		default:
			out = append(out, token{text: string(c)})
			i++
		}
	}
	return out
}

func isWord(c byte) bool {
	return c == '_' || c == '$' || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= 0x80
}

var notAlias = map[string]bool{
	"on": true, "using": true, "where": true, "join": true, "left": true, "right": true, "inner": true,
	"outer": true, "full": true, "cross": true, "natural": true, "group": true, "order": true, "limit": true,
	"set": true, "union": true, "having": true, "window": true, "for": true, "offset": true, "returning": true,
	"values": true, "select": true, "tablesample": true, "except": true, "intersect": true, "lateral": true,
}

// joins finds the column comparisons between tables in one statement. It is a scan, not a
// parser: resolve turns a written table name into a table ID or "", and an alias used for two
// different tables in the statement is ignored, so a mistake loses evidence rather than inventing it.
func joins(sql string, resolve func(schema, name string) string) []join {
	toks := lex(sql)
	at := func(i int) token {
		if i < len(toks) {
			return toks[i]
		}
		return token{}
	}
	alias := map[string]string{}
	bind := func(name, table string) {
		if old, ok := alias[name]; ok && old != table {
			table = ""
		}
		alias[name] = table
	}
	// tableRef reads "schema.table [as] alias" at i and returns the position after it.
	tableRef := func(i int) int {
		if at(i).text == "only" || at(i).text == "lateral" {
			i++
		}
		for at(i).text == "(" { // pg_get_viewdef wraps nested joins in parentheses.
			i++
		}
		if !at(i).ident || !at(i).quote && at(i).text == "select" {
			return i
		}
		schema, name := "", at(i).text
		i++
		if at(i).text == "." && at(i+1).ident {
			schema, name = name, at(i+1).text
			i += 2
		}
		table := resolve(schema, name)
		if at(i).text == "as" {
			i++
		}
		if t := at(i); t.ident && (t.quote || !notAlias[t.text]) {
			bind(t.text, table)
			i++
		} else {
			bind(name, table)
		}
		return i
	}
	for i := 0; i < len(toks); i++ {
		if t := toks[i]; !t.ident || t.quote || t.text != "from" && t.text != "join" && t.text != "update" {
			continue
		}
		next := tableRef(i + 1)
		for at(next).text == "," {
			next = tableRef(next + 1)
		}
	}

	var out []join
	column := func(i int) (table, col string, ok bool) {
		if at(i).ident && at(i+1).text == "." && at(i+2).ident && at(i+3).text != "." && at(i+3).text != "(" {
			table = alias[at(i).text]
			return table, at(i + 2).text, table != ""
		}
		return "", "", false
	}
	for i := range toks {
		if i > 0 && at(i-1).text == "." {
			continue
		}
		lt, lc, ok := column(i)
		if !ok || at(i+3).text != "=" {
			continue
		}
		rt, rc, ok := column(i + 4)
		if ok && (lt != rt || lc != rc) {
			out = append(out, join{lt, lc, rt, rc})
		}
	}
	return out
}
