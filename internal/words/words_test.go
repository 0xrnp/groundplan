package words

import (
	"strings"
	"testing"
)

func TestSplit(t *testing.T) {
	for in, want := range map[string]string{
		"order_item_id": "order item id", "orderItemID": "order item id", "HTTPServer": "http server",
		"p_ci_builds": "p ci builds", "oauth2_token": "oauth2 token", "": "",
	} {
		if got := strings.Join(Split(in), " "); got != want {
			t.Errorf("Split(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSingular(t *testing.T) {
	for in, want := range map[string]string{
		"customers": "customer", "categories": "category", "addresses": "address", "boxes": "box",
		"people": "person", "status": "status", "analysis": "analysis", "address": "address", "series": "series",
	} {
		if got := Singular(in); got != want {
			t.Errorf("Singular(%q) = %q, want %q", in, got, want)
		}
	}
}
