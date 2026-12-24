package main

import (
	"io"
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
