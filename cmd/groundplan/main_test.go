package main

import (
	"io"
	"slices"
	"strings"
	"testing"
)

// A mistyped command must not print the password into a terminal log or a CI job.
func TestMessagesNeverRepeatThePassword(t *testing.T) {
	t.Setenv("DATABASE_URL", "")
	for _, args := range [][]string{
		{"postgres://u:SECRET@127.0.0.1:1/db"},
		{"open", "--port", "postgres://u:SECRET@127.0.0.1:1/db"},
		{"open", "--SECRET", "postgres://u:SECRET@127.0.0.1:1/db"},
		{"open", "--no-browser", "true", "postgres://u:SECRET@127.0.0.1:1/db"},
		{"build", "postgres://u:1234/SECRET@127.0.0.1:1/db"},
		{"build", "postgres://u:1234?SECRET@127.0.0.1:1/db"},
		{"build", "postgres://u:1234#SECRET@127.0.0.1:1/db"},
		{"build", "postgres://u:SECRET@bad host/db"},
		{"build", "postgres://u:SECRET@127.0.0.1:1/db"},
		{"build", "host=127.0.0.1 port=1 password=SECRET dbname=db"},
		{"build", "--databases", "postgres://u:SECRET@127.0.0.1:1/db", "postgres://u@127.0.0.1:1/db"},
		{"build", "--databases", "a,host=127.0.0.1 password=SECRET", "postgres://u@127.0.0.1:1/db"},
	} {
		var out strings.Builder
		if len(args) > 1 && args[0] == "build" {
			args = append([]string{"build", "-o", t.TempDir()}, args[1:]...)
		}
		err := run(t.Context(), args, io.Writer(&out))
		if err == nil {
			t.Errorf("%d arguments: got no error", len(args))
		} else if strings.Contains(err.Error()+out.String(), "SECRET") {
			t.Errorf("a message repeats the password: %s", strings.ReplaceAll(err.Error(), "SECRET", "<password>"))
		}
	}
}

func TestSplit(t *testing.T) {
	for list, want := range map[string][]string{
		"":                         nil,
		" , ":                      nil,
		"orders":                   {"orders"},
		"orders, billing,,orders,": {"orders", "billing"},
	} {
		if got := split(list); !slices.Equal(got, want) {
			t.Errorf("split(%q) = %q, want %q", list, got, want)
		}
	}
}

// Which of several databases failed is the first thing to know.
func TestAnErrorNamesTheDatabase(t *testing.T) {
	err := run(t.Context(), []string{"build", "-o", t.TempDir(), "--databases", "orders,billing", "postgres://u:SECRET@127.0.0.1:1/db"}, io.Discard)
	if err == nil || !strings.HasPrefix(err.Error(), "database orders: ") || strings.Contains(err.Error(), "SECRET") {
		t.Error("want an error that starts with the database and leaves the password out")
	}
}
