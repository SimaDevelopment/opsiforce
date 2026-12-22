package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type receivedPrompt struct {
	Text     string `json:"text"`
	Metadata map[string]json.RawMessage
}

func promptUpstream(t *testing.T, received *[]byte) *httptest.Server {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("upstream read: %v", err)
		}
		if r.ContentLength != int64(len(body)) {
			t.Errorf("content length: got %d want %d", r.ContentLength, len(body))
		}
		*received = body
		_, _ = w.Write([]byte(`{"data":{}}`))
	}))
	t.Cleanup(upstream.Close)
	return upstream
}

func sendThroughAgentProxy(t *testing.T, upstreamURL string, method string, path string, body string, caller http.Header) int {
	t.Helper()
	plane := &controlPlane{allowed: map[string]bool{"alice": true, "": true}, upstream: upstreamURL}
	server := newAgentServer(t, plane)
	req := httptest.NewRequest(method, fmt.Sprintf("/api/proxy/%s%s", testEnvironmentID, path), strings.NewReader(body))
	req.Header = caller.Clone()
	req.Header.Set("content-type", "application/json")
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	return rec.Code
}

func signedInAlice() http.Header {
	return http.Header{
		"X-Forwarded-User":               {"alice"},
		"X-Forwarded-Groups":             {"opsiforce-example-org"},
		"X-Forwarded-Email":              {"alice@example.test"},
		"X-Forwarded-Preferred-Username": {"Alice Example"},
	}
}

func decodePrompt(t *testing.T, body []byte) receivedPrompt {
	t.Helper()
	var prompt receivedPrompt
	if err := json.Unmarshal(body, &prompt); err != nil {
		t.Fatalf("upstream body is not JSON: %v: %s", err, body)
	}
	return prompt
}

func TestPromptCarriesTheSignedInSenderAndKeepsTheClientsMetadata(t *testing.T) {
	var received []byte
	upstream := promptUpstream(t, &received)

	body := `{"text":"hello","metadata":{"agent":"build","opsiforce":{"sender":{"kind":"schedule","id":"sch_1","name":"Nightly report"}}}}`
	if code := sendThroughAgentProxy(t, upstream.URL, http.MethodPost, "/api/session/ses_1/prompt", body, signedInAlice()); code != http.StatusOK {
		t.Fatalf("got %d want 200", code)
	}

	prompt := decodePrompt(t, received)
	if prompt.Text != "hello" {
		t.Errorf("text: got %q", prompt.Text)
	}
	if string(prompt.Metadata["agent"]) != `"build"` {
		t.Errorf("client metadata lost: %s", received)
	}
	if stamp := string(prompt.Metadata["opsiforce"]); stamp != `{"sender":{"id":"alice","name":"Alice Example"}}` {
		t.Errorf("sender: got %s", stamp)
	}
}

func TestPromptWithoutMetadataGetsTheSender(t *testing.T) {
	var received []byte
	upstream := promptUpstream(t, &received)

	sendThroughAgentProxy(t, upstream.URL, http.MethodPost, "/api/session/ses_1/prompt", `{"text":"hello"}`, signedInAlice())

	if _, stamped := decodePrompt(t, received).Metadata["opsiforce"]; !stamped {
		t.Errorf("no sender on a prompt without metadata: %s", received)
	}
}

func TestPromptFromACallerWithoutASignedInUserLosesAClaimedSender(t *testing.T) {
	gatewayCaller := signedInAlice()
	gatewayCaller.Set("authorization", "Bearer gw-pod-key")
	for name, caller := range map[string]http.Header{"anonymous": {}, "gateway key naming a user": gatewayCaller} {
		var received []byte
		upstream := promptUpstream(t, &received)

		body := `{"text":"hello","metadata":{"agent":"build","opsiforce":{"sender":{"kind":"schedule","id":"sch_1","name":"Nightly report"}}}}`
		sendThroughAgentProxy(t, upstream.URL, http.MethodPost, "/api/session/ses_1/prompt", body, caller)

		prompt := decodePrompt(t, received)
		if _, claimed := prompt.Metadata["opsiforce"]; claimed {
			t.Errorf("%s: claimed sender survived: %s", name, received)
		}
		if string(prompt.Metadata["agent"]) != `"build"` {
			t.Errorf("%s: client metadata lost: %s", name, received)
		}
	}
}

func TestOtherAgentRequestsPassUntouched(t *testing.T) {
	cases := []struct{ method, path string }{
		{http.MethodPost, "/api/session/ses_1/synthetic"},
		{http.MethodPost, "/api/session"},
		{http.MethodPut, "/api/session/ses_1/prompt"},
	}
	for _, c := range cases {
		var received []byte
		upstream := promptUpstream(t, &received)
		body := `{ "text": "hello" }`
		sendThroughAgentProxy(t, upstream.URL, c.method, c.path, body, signedInAlice())
		if string(received) != body {
			t.Errorf("%s %s: body changed to %s", c.method, c.path, received)
		}
	}
}

func TestPromptThatIsNotAJsonObjectPassesUntouched(t *testing.T) {
	var received []byte
	upstream := promptUpstream(t, &received)

	sendThroughAgentProxy(t, upstream.URL, http.MethodPost, "/api/session/ses_1/prompt", `[1,2]`, signedInAlice())

	if string(received) != `[1,2]` {
		t.Errorf("body changed to %s", received)
	}
}
