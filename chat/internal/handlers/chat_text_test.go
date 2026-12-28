package handlers

import (
	"strings"
	"testing"
)

func TestValidateChatText(t *testing.T) {
	tests := []struct {
		name    string
		text    string
		wantErr bool
	}{
		{name: "plain text", text: "hello world"},
		{name: "empty", text: ""},
		{name: "less than digit", text: "<3"},
		{name: "less than with spaces", text: "a < b and c > d"},
		{name: "trailing less than", text: "5 <"},
		{name: "sloth marker", text: "Try [[sloth:AAIINR]] yourself!"},
		{name: "numeric entity", text: "hi &#x1f61a;"},
		{name: "ampersand", text: "salt & pepper"},
		{name: "img tag", text: `<img src=x onerror="alert(1)">`, wantErr: true},
		{name: "script tag", text: "<script>alert(1)</script>", wantErr: true},
		{name: "closing tag", text: "</div>", wantErr: true},
		{name: "doctype", text: "<!DOCTYPE html>", wantErr: true},
		{name: "processing instruction", text: "<?php echo 1 ?>", wantErr: true},
		{name: "uppercase tag", text: "<IMG SRC=x>", wantErr: true},
		{name: "tag after text", text: "hello <b>world</b>", wantErr: true},
		{name: "exactly 1000 ASCII runes", text: strings.Repeat("a", 1000)},
		{name: "1001 ASCII runes", text: strings.Repeat("a", 1001), wantErr: true},
		{name: "exactly 1000 emoji runes", text: strings.Repeat("😀", 1000)},
		{name: "1001 emoji runes", text: strings.Repeat("😀", 1001), wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := validateChatText(tt.text)
			if (err != nil) != tt.wantErr {
				t.Errorf("validateChatText(%q) error = %v, wantErr %v", tt.text, err, tt.wantErr)
			}
		})
	}
}
