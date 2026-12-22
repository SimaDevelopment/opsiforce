package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"regexp"

	"opsiforce/proxy/internal/backend"
)

const (
	maxStampedPromptBytes  = 96 << 20
	promptTooLargeResponse = `{"error":"Prompt is too large"}`
)

var promptPathPattern = regexp.MustCompile(`^/api/session/[^/]+/prompt$`)

type promptSender struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func isPromptRequest(r *http.Request, upstreamPath string) bool {
	return r.Method == http.MethodPost && promptPathPattern.MatchString(upstreamPath)
}

func stampPromptSender(w http.ResponseWriter, r *http.Request) error {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxStampedPromptBytes))
	if err != nil {
		return err
	}
	stamped := withPromptSender(body, r.Header)
	r.Body = io.NopCloser(bytes.NewReader(stamped))
	r.ContentLength = int64(len(stamped))
	r.TransferEncoding = nil
	return nil
}

func withPromptSender(body []byte, headers http.Header) []byte {
	var prompt map[string]json.RawMessage
	if json.Unmarshal(body, &prompt) != nil || prompt == nil {
		return body
	}

	var metadata map[string]json.RawMessage
	if json.Unmarshal(prompt["metadata"], &metadata) != nil || metadata == nil {
		metadata = map[string]json.RawMessage{}
	}

	delete(metadata, "opsiforce")
	if id := headers.Get("X-Forwarded-User"); id != "" && backend.GatewayBearer(headers) == "" {
		name := headers.Get("X-Forwarded-Preferred-Username")
		if name == "" {
			name = headers.Get("X-Forwarded-Email")
		}
		metadata["opsiforce"], _ = json.Marshal(map[string]promptSender{"sender": {ID: id, Name: name}})
	}

	prompt["metadata"], _ = json.Marshal(metadata)
	stamped, _ := json.Marshal(prompt)
	return stamped
}
