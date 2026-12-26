package notes

import (
	"slices"
	"strings"
	"testing"

	"github.com/0xrnp/groundplan/internal/model"
)

func shop(prefix string) *model.Schema {
	table := func(name string, columns ...string) model.Table {
		t := model.Table{ID: prefix + "public." + name, PrimaryKey: []string{"id"}}
		for _, c := range append([]string{"id"}, columns...) {
			t.Columns = append(t.Columns, model.Column{Name: c})
		}
		return t
	}
	return &model.Schema{
		Tables: []model.Table{table("customers"), table("staff"), table("orders", "customer_id", "buyer")},
		Relations: []model.Relation{{
			From: prefix + "public.orders", FromColumns: []string{"customer_id"}, To: prefix + "public.customers",
			ToColumns: []string{"id"}, Certainty: model.Likely,
		}},
		Areas: []model.Area{{ID: "orders", Name: "Orders"}},
	}
}

func links(t *testing.T, list string) Notes {
	t.Helper()
	n, err := Read([]byte(`{"links":[` + list + `]}`))
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func said(s *model.Schema) []string {
	var out []string
	for _, r := range s.Relations {
		out = append(out, r.FromColumns[0]+" "+r.To+" "+string(r.Certainty))
	}
	return out
}

const (
	customer = `{"from":"public.orders","column":"customer_id","to":"public.customers","toColumn":"id"`
	staff    = `{"from":"public.orders","column":"customer_id","to":"public.staff","toColumn":"id"`
	buyer    = `{"from":"public.orders","column":"buyer","to":"public.customers","toColumn":"id"`
)

func TestApply(t *testing.T) {
	for _, c := range []struct {
		name, file string
		want       []string
	}{
		{"a right guess is confirmed", customer + `,"right":true}`, []string{"customer_id public.customers confirmed"}},
		{"a wrong one goes", customer + `,"right":false}`, nil},
		{"the right target replaces the guess", staff + `,"right":true}`, []string{"customer_id public.staff confirmed"}},
		{"a link that was not found is added", buyer + `,"right":true}`,
			[]string{"customer_id public.customers likely", "buyer public.customers confirmed"}},
		{"saying no to another target changes nothing", staff + `,"right":false}`, []string{"customer_id public.customers likely"}},
	} {
		s := shop("")
		n := links(t, c.file)
		n.Apply(s, "")
		n.Apply(s, "") // A second pass, as over a joined map, changes nothing.
		if got := said(s); !slices.Equal(got, c.want) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

func TestForeignKeysStand(t *testing.T) {
	for _, right := range []string{"true", "false"} {
		s := shop("")
		s.Relations[0].Certainty = model.Declared
		stale := links(t, customer+`,"right":`+right+`}`).Finish(s)
		if got := said(s); !slices.Equal(got, []string{"customer_id public.customers declared"}) {
			t.Errorf("right %s: %q", right, got)
		}
		if (len(stale) == 1) != (right == "false") {
			t.Errorf("right %s: %q", right, stale)
		}
	}
}

func TestForeignKeyWinsOverAnotherTarget(t *testing.T) {
	s := shop("")
	s.Relations[0].Certainty = model.Declared
	stale := links(t, staff+`,"right":true}`).Finish(s)
	if got := said(s); !slices.Equal(got, []string{"customer_id public.customers declared"}) || len(stale) != 1 {
		t.Errorf("links %q, stale %q", got, stale)
	}
}

func TestSeveralDatabases(t *testing.T) {
	file := strings.ReplaceAll(customer, `"public.`, `"shop/public.`) + `,"right":true}`
	s := shop("") // One of the databases, before they are joined.
	links(t, file).Apply(s, "shop/")
	if got := said(s); !slices.Equal(got, []string{"customer_id public.customers confirmed"}) {
		t.Errorf("before joining: %q", got)
	}
	joined := shop("shop/")
	if stale := links(t, file).Finish(joined); len(stale) != 0 {
		t.Errorf("stale: %q", stale)
	}
	if got := said(joined); !slices.Equal(got, []string{"customer_id shop/public.customers confirmed"}) {
		t.Errorf("after joining: %q", got)
	}
}

func TestAreaNotesAndWhatNoLongerFits(t *testing.T) {
	n, err := Read([]byte(`{"areas":{"Orders":"ask the shop team","Gone":"x"},
		"links":[{"from":"public.orders","column":"old_id","to":"public.customers","toColumn":"id","right":true}]}`))
	if err != nil {
		t.Fatal(err)
	}
	s := shop("")
	stale := n.Finish(s)
	want := []string{"there is no area Gone", "there is no column public.orders.old_id"}
	if !slices.Equal(stale, want) || s.Areas[0].Note != "ask the shop team" || len(s.Relations) != 1 {
		t.Errorf("stale %q, note %q, links %q", stale, s.Areas[0].Note, said(s))
	}
}

func TestReadRefusesMistakes(t *testing.T) {
	for name, file := range map[string]string{
		"not JSON":             `links:`,
		"a misspelled field":   `{"link":[]}`,
		"no answer":            `{"links":[` + customer + `}]}`,
		"two answers":          `{"links":[` + customer + `,"right":true},` + customer + `,"right":false}]}`,
		"two right targets":    `{"links":[` + customer + `,"right":true},` + staff + `,"right":true}]}`,
		"two objects in a row": `{} {}`,
	} {
		if _, err := Read([]byte(file)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}
