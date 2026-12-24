package introspect_test

import (
	"os"
	"strings"
	"testing"

	"github.com/0xrnp/groundplan/internal/infer"
	"github.com/0xrnp/groundplan/internal/introspect"
	"github.com/0xrnp/groundplan/internal/model"
)

// TestAccuracy hides every foreign key of real databases and measures how many the finder gets
// back. Set GROUNDPLAN_TEST_DSNS to a space-separated list of databases to run it.
func TestAccuracy(t *testing.T) {
	dsns := strings.Fields(os.Getenv("GROUNDPLAN_TEST_DSNS"))
	if len(dsns) == 0 {
		t.Skip("GROUNDPLAN_TEST_DSNS is not set")
	}
	for _, dsn := range dsns {
		res, err := introspect.Read(t.Context(), dsn, introspect.Options{})
		if err != nil {
			t.Fatal(err)
		}
		s := res.Schema
		t.Run(s.Database, func(t *testing.T) {
			// A column may have several keys, one per partitioned parent, so any of them is right.
			real := map[string]map[string]bool{}
			for _, r := range s.Relations {
				if len(r.FromColumns) == 1 {
					k := r.From + "/" + r.FromColumns[0]
					if real[k] == nil {
						real[k] = map[string]bool{}
					}
					real[k][r.To+"/"+r.ToColumns[0]] = true
				}
			}
			s.Relations = nil
			type tally struct{ right, wrong, extra int }
			got := map[model.Certainty]*tally{model.Likely: {}, model.Possible: {}}
			var wrong []string
			for _, r := range infer.Relations(&s, nil) {
				k, to := r.From+"/"+r.FromColumns[0], r.To+"/"+r.ToColumns[0]
				switch {
				case real[k] == nil:
					got[r.Certainty].extra++
				case real[k][to]:
					got[r.Certainty].right++
				default:
					got[r.Certainty].wrong++
					wrong = append(wrong, k+" > "+to)
				}
			}
			found := got[model.Likely].right + got[model.Possible].right
			t.Logf("%d tables and views, %d keys hidden, %d found again (%d%%)", len(s.Tables), len(real), found, 100*found/max(1, len(real)))
			for _, c := range []model.Certainty{model.Likely, model.Possible} {
				g := got[c]
				t.Logf("%-8s right %d, wrong table %d (%.1f%% right), no key to compare with %d",
					c, g.right, g.wrong, 100*float64(g.right)/float64(max(1, g.right+g.wrong)), g.extra)
			}
			if len(wrong) > 0 {
				t.Logf("wrong, first few: %s", strings.Join(wrong[:min(8, len(wrong))], "; "))
			}
		})
	}
}
