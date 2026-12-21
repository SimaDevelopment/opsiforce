package server

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"opsiforce/proxy/internal/backend"
	"opsiforce/proxy/internal/bufferpool"
	"opsiforce/proxy/internal/config"
	"opsiforce/proxy/internal/proxycache"
	"opsiforce/proxy/internal/requestlog"
)

var projectIDPattern = regexp.MustCompile(`^[a-z0-9-]+$`)

const (
	retryAfterHeader         = "Retry-After"
	restartRetryAfterSeconds = 5
)

var (
	restartingBody = []byte(`{"error":"Pod is restarting, please retry"}`)
	badGatewayBody = []byte(`{"error":"Project upstream is unavailable"}`)
	notFoundBody   = []byte(`{"error":"Project not found"}`)
	disabledBody   = []byte(`{"error":"Project is disabled"}`)
)

var unprotectedRouteBody = []byte(`{"error":"App sign-in is not configured for this host"}`)
var crossOriginUpgradeBody = []byte(`{"error":"A signed-in connection upgrade must come from the App's own origin"}`)

const (
	logModeOff      = "off"
	logModeMetadata = "metadata"
	logModeFull     = "full"
)

// logConfig is the effective request-logging policy for a single app request,
// resolved from the control-plane response with proxy-level fallbacks.
type logConfig struct {
	mode      string
	bodyLimit int
}

// captureBody reports whether request/response bodies should be captured for
// this request. Bodies are only captured in "full" mode and only when a
// positive byte budget is configured; in every other case the proxy streams
// without buffering for logging.
func (c logConfig) captureBody() bool {
	return c.mode == logModeFull && c.bodyLimit > 0
}

// logSettings resolves the per-project logging policy delivered by the control
// plane. A nil policy (older backend, or a non-logging surface) falls back to
// full logging with the proxy's default body limit, so behaviour is unchanged
// until a project explicitly opts into something lighter.
func (s *Server) logSettings(cfg *backend.LoggingConfig) logConfig {
	resolved := logConfig{mode: logModeFull, bodyLimit: s.cfg.RequestLogBodyLimit}

	if cfg != nil {
		if cfg.Mode != "" {
			resolved.mode = cfg.Mode
		}
		resolved.bodyLimit = cfg.BodyLimit
	}

	if resolved.bodyLimit < 0 {
		resolved.bodyLimit = 0
	}

	return resolved
}

// capturingReader tees up to limit bytes of a streamed response into an
// in-memory buffer while passing every byte through to the client untouched.
// This lets the proxy log a bounded prefix of a response without ever
// buffering the whole body — preserving streaming (SSE, chunked) and capping
// per-request memory at limit bytes. A request body is read by the transport's
// own goroutine, which may outlive RoundTrip, so the capture is guarded.
type capturingReader struct {
	src     io.Reader
	mu      sync.Mutex
	capture []byte
	limit   int
}

func newCapturingReader(src io.Reader, limit int) *capturingReader {
	return &capturingReader{src: src, limit: limit}
}

func (c *capturingReader) Read(p []byte) (int, error) {
	n, err := c.src.Read(p)
	c.mu.Lock()
	defer c.mu.Unlock()
	if n > 0 && len(c.capture) < c.limit {
		remaining := c.limit - len(c.capture)
		if remaining > n {
			remaining = n
		}
		c.capture = append(c.capture, p[:remaining]...)
	}
	return n, err
}

func (c *capturingReader) captured() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return string(c.capture)
}

// teedBody streams a request body to the App while capturing its prefix.
type teedBody struct {
	*capturingReader
	io.Closer
}

type Server struct {
	cfg         config.Config
	backend     *backend.Client
	transport   *http.Transport
	bufferPool  *bufferpool.Pool
	cache       *proxycache.Cache
	logger      *requestlog.Logger
	wsKeepAlive *upgradeKeepAlive
}

func New(
	cfg config.Config,
	backendClient *backend.Client,
	requestLogger *requestlog.Logger,
) *Server {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConns = 200
	transport.MaxIdleConnsPerHost = 64
	transport.IdleConnTimeout = 90 * time.Second
	transport.TLSHandshakeTimeout = 10 * time.Second
	transport.ExpectContinueTimeout = time.Second

	return &Server{
		cfg:        cfg,
		backend:    backendClient,
		transport:  transport,
		bufferPool: bufferpool.New(32 * 1024),
		cache:      proxycache.New(),
		logger:     requestLogger,
		wsKeepAlive: newUpgradeKeepAlive(
			backendClient.TouchActivity,
			cfg.WebsocketKeepAliveInterval,
			cfg.ControlPlaneTimeout,
		),
	}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/health" {
		writeJSONStatus(w, http.StatusOK, []byte(`{"status":"ok"}`))
		return
	}

	if s.cfg.Mode != config.ModeApp {
		stripReservedHeaders(r.Header)
	}
	switch s.cfg.Mode {
	case config.ModeAgent:
		s.handleAgent(w, r)
	case config.ModeApp:
		s.handleApp(w, r)
	case config.ModeVSCode:
		s.handleSubdomain(w, r, backend.SurfaceVSCode)
	case config.ModeDB:
		s.handleSubdomain(w, r, backend.SurfaceDB)
	default:
		writeJSONStatus(w, http.StatusNotFound, notFoundBody)
	}
}

func (s *Server) Close(ctx context.Context) error {
	s.transport.CloseIdleConnections()

	var errs []error

	if s.logger != nil {
		if err := s.logger.Close(ctx); err != nil {
			errs = append(errs, err)
		}
	}

	return errors.Join(errs...)
}

func (s *Server) handleAgent(w http.ResponseWriter, r *http.Request) {
	projectID, upstreamPath, ok := extractAgentProject(r.URL.Path)
	if !ok {
		writeJSONStatus(w, http.StatusNotFound, notFoundBody)
		return
	}

	if strings.HasPrefix(upstreamPath, "/_desktop/") && !desktopOriginAllowed(r) {
		writeJSONStatus(w, http.StatusForbidden, []byte(`{"error":"Desktop requests must be same-origin"}`))
		return
	}

	ensured, err := s.resolve(r.Context(), projectID, backend.SurfaceAgent, r.Header, authSignature(r.Header))
	if err != nil {
		s.writeEnsureError(w, r, err)
		return
	}

	if ensured.State != "ready" {
		s.writeStateResponse(w, r, ensured.State)
		return
	}

	targetURL, err := buildTargetURL(ensured.Upstream, upstreamPath, r.URL.RawQuery)
	if err != nil {
		s.sendFailureResponse(w, r, projectID)
		return
	}

	if isUpgradeRequest(r) {
		release := s.wsKeepAlive.acquire(projectID, backend.SurfaceAgent)
		defer release()
	}

	if isPromptRequest(r, upstreamPath) {
		if err := stampPromptSender(w, r); err != nil {
			writeJSONStatus(w, http.StatusRequestEntityTooLarge, []byte(promptTooLargeResponse))
			return
		}
	}

	s.serveReverseProxy(w, r, projectID, targetURL, reverseProxyOptions{stripUserIdentity: true})
}

// Desktop input and lifecycle changes use the existing project authorization.
// Also reject cross-site WebSocket handshakes and browser mutations (CSRF).
func desktopOriginAllowed(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return !isUpgradeRequest(r)
	} // CLI calls still require project authorization.
	parsed, err := url.Parse(origin)
	// Opsiforce's browser origin is HTTPS. The internal oauth2/nginx hops
	// are HTTP and may replace X-Forwarded-Proto, so do not infer the
	// browser's scheme from the last hop.
	return err == nil && parsed.Scheme == "https" &&
		strings.EqualFold(parsed.Host, r.Host) && parsed.User == nil && parsed.Path == "" && parsed.RawQuery == "" && parsed.Fragment == ""
}

func (s *Server) handleApp(w http.ResponseWriter, r *http.Request) {
	stripPlatformCookies(r.Header)
	crossOriginSignIn := signedInFromAnotherOrigin(r)
	if !crossOriginSignIn {
		setCORSHeaders(w, r)
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if crossOriginSignIn && isUpgradeRequest(r) {
		writeJSONStatus(w, http.StatusForbidden, crossOriginUpgradeBody)
		return
	}

	ensured, err := s.resolveApp(r.Context(), r.Host, r.Header)
	if err != nil {
		s.writeEnsureError(w, r, err)
		return
	}

	if ensured.Protected && r.Header.Get(unprotectedRouteHeader) != "" {
		slog.Warn("protected App reached through the unprotected apps route", "environmentId", ensured.EnvironmentID, "host", r.Host)
		writeJSONStatus(w, http.StatusForbidden, unprotectedRouteBody)
		return
	}

	if ensured.Action == backend.ActionRedirect {
		w.Header().Set("Location", "https://"+ensured.CanonicalHost+r.URL.RequestURI())
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusPermanentRedirect)
		return
	}

	environmentID := ensured.EnvironmentID
	forwarded := acceptForwarding(r.Header, environmentID, s.cfg.AppAuthForwardingSigningKey)
	if forwarded && !sameOriginForwarding(r) {
		w.Header().Del("Access-Control-Allow-Origin")
		w.Header().Del("Access-Control-Allow-Credentials")
		writeJSONStatus(w, http.StatusForbidden, []byte(`{"error":"Forwarded-token requests must be same-origin"}`))
		return
	}

	if ensured.State != "ready" {
		s.writeStateResponse(w, r, ensured.State)
		return
	}

	targetURL, err := buildTargetURL(ensured.Upstream, pathOrSlash(r.URL.Path), r.URL.RawQuery)
	if err != nil {
		s.sendFailureResponse(w, r, environmentID)
		return
	}

	if isUpgradeRequest(r) {
		release := s.wsKeepAlive.acquire(environmentID, backend.SurfaceApp)
		defer release()
		s.serveReverseProxy(w, r, environmentID, targetURL, reverseProxyOptions{})
		return
	}

	logCfg := s.logSettings(ensured.Logging)
	captureBody := logCfg.captureBody()

	startedAt := time.Now()
	requestBody, loggedRequestBody, err := s.readRequestBody(r, captureBody, logCfg.bodyLimit)
	if err != nil {
		writeJSONStatus(w, http.StatusBadRequest, badGatewayBody)
		return
	}

	responseResult, err := s.roundTripAppRequest(r, targetURL, requestBody, captureBody, logCfg.bodyLimit, ensured.PreviewFrameOrigin)
	if err != nil {
		s.sendFailureResponse(w, r, environmentID)
		return
	}

	if responseResult.restart {
		s.sendFailureResponse(w, r, environmentID)
		return
	}

	if crossOriginSignIn {
		dropCORSHeaders(responseResult.headers)
	}
	writeHeaderMap(w.Header(), responseResult.headers)
	if forwarded {
		w.Header().Set("Cache-Control", "no-store")
	}
	w.WriteHeader(responseResult.statusCode)

	responseBodyText := responseResult.responseBody
	if len(responseResult.body) > 0 {
		_, _ = w.Write(responseResult.body)
	} else if responseResult.stream != nil {
		defer responseResult.stream.Close()
		// In full mode capture the body for any response that is text or carries no
		// Content-Type (most untyped app responses are JSON/text); explicitly binary
		// content types are streamed without capture to keep the log text-only.
		if captureBody && (responseResult.contentType == "" || isTextContent(responseResult.contentType)) {
			capturer := newCapturingReader(responseResult.stream, logCfg.bodyLimit)
			size, copyErr := copyBuffer(w, capturer, s.bufferPool)
			responseResult.responseSize = size
			responseBodyText = capturer.captured()
			if copyErr != nil {
				slog.Debug("app response stream interrupted", "environmentId", environmentID, "error", copyErr.Error())
			}
		} else {
			size, copyErr := copyBuffer(w, responseResult.stream, s.bufferPool)
			responseResult.responseSize = size
			if copyErr != nil {
				slog.Debug("app response stream interrupted", "environmentId", environmentID, "error", copyErr.Error())
			}
		}
	}

	if logCfg.mode != logModeOff && s.logger != nil {
		s.logger.Log(ensured.Directory, requestlog.Entry{
			Method:          r.Method,
			URL:             r.URL.RequestURI(),
			Domain:          r.Host,
			SourceIP:        sourceIP(r),
			Status:          responseResult.statusCode,
			Size:            responseResult.responseSize,
			DurationMillis:  time.Since(startedAt).Milliseconds(),
			RequestHeaders:  jsonHeader(r.Header),
			ResponseHeaders: jsonHeader(responseResult.headers),
			RequestBody:     loggedRequestBody(),
			ResponseBody:    responseBodyText,
		})
	}
}

func (s *Server) handleSubdomain(w http.ResponseWriter, r *http.Request, surface backend.Surface) {
	setCORSHeaders(w, r)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	projectID := extractProjectIDFromHost(r.Host)
	if projectID == "" {
		writeJSONStatus(w, http.StatusBadRequest, []byte(`{"error":"Invalid subdomain"}`))
		return
	}

	ensured, err := s.resolve(r.Context(), projectID, surface, r.Header, authSignature(r.Header))
	if err != nil {
		s.writeEnsureError(w, r, err)
		return
	}

	if ensured.State != "ready" {
		s.writeStateResponse(w, r, ensured.State)
		return
	}

	targetBase := ensured.Upstream

	targetURL, err := buildTargetURL(targetBase, pathOrSlash(r.URL.Path), r.URL.RawQuery)
	if err != nil {
		s.sendFailureResponse(w, r, projectID)
		return
	}

	if isUpgradeRequest(r) {
		release := s.wsKeepAlive.acquire(projectID, surface)
		defer release()
	}

	s.serveReverseProxy(w, r, projectID, targetURL, reverseProxyOptions{
		dropAcceptEncoding: true,
		stripFrameHeaders:  true,
		stripOriginUpgrade: true,
		stripUserIdentity:  true,
	})
}

func (s *Server) resolve(
	ctx context.Context,
	projectID string,
	surface backend.Surface,
	headers http.Header,
	authKey string,
) (backend.EnsureResponse, error) {
	if backend.GatewayBearer(headers) != "" {
		return s.backend.Ensure(ctx, projectID, surface, headers)
	}

	cacheKey := fmt.Sprintf("%s|%s|%s", projectID, surface, authKey)

	return s.cache.GetOrLoad(ctx, cacheKey, s.cacheTTL, func(ctx context.Context) (backend.EnsureResponse, error) {
		return s.backend.Ensure(ctx, projectID, surface, headers)
	})
}

func (s *Server) resolveApp(ctx context.Context, host string, headers http.Header) (backend.EnsureResponse, error) {
	if backend.GatewayBearer(headers) != "" {
		return s.backend.EnsureApp(ctx, host, headers)
	}

	cacheKey := fmt.Sprintf("%s|%s|%s", host, backend.SurfaceApp, authSignature(headers))

	return s.cache.GetOrLoad(ctx, cacheKey, s.cacheTTL, func(ctx context.Context) (backend.EnsureResponse, error) {
		return s.backend.EnsureApp(ctx, host, headers)
	})
}

func (s *Server) cacheTTL(ensured backend.EnsureResponse) time.Duration {
	if ensured.State == "ready" {
		return s.cfg.ReadyCacheTTL
	}

	return s.cfg.NonReadyCacheTTL
}

func (s *Server) writeEnsureError(w http.ResponseWriter, r *http.Request, err error) {
	var statusErr *backend.StatusError
	if errors.As(err, &statusErr) {
		s.writeStatusError(w, r, statusErr)
		return
	}

	s.writeError(w, r, unresponsive)
}

func (s *Server) sendFailureResponse(w http.ResponseWriter, r *http.Request, projectID string) {
	restart, err := s.reportFailure(r.Context(), projectID)
	if err != nil {
		var statusErr *backend.StatusError
		if errors.As(err, &statusErr) && statusErr.StatusCode == http.StatusNotFound {
			s.writeError(w, r, notFound)
			return
		}

		slog.Error("proxy failure reporting failed", "projectId", projectID, "error", err.Error())
		s.writeError(w, r, unresponsive)
		return
	}

	if restart {
		s.writeRestarting(w, r)
		return
	}

	s.writeError(w, r, unresponsive)
}

func (s *Server) reportFailure(ctx context.Context, projectID string) (bool, error) {
	s.cache.InvalidateEnvironment(projectID)
	return s.backend.ReportFailure(ctx, projectID)
}

type appProxyResult struct {
	restart      bool
	statusCode   int
	headers      http.Header
	body         []byte
	stream       io.ReadCloser
	contentType  string
	responseSize int64
	responseBody string
}

func (s *Server) roundTripAppRequest(
	r *http.Request,
	targetURL *url.URL,
	requestBody []byte,
	captureBody bool,
	bodyLimit int,
	previewFrameOrigin string,
) (appProxyResult, error) {
	outgoing := r.Clone(r.Context())
	outgoing.URL = targetURL
	outgoing.Host = localHostOf(targetURL)
	outgoing.RequestURI = ""
	outgoing.Header = copyRequestHeaders(r.Header, true)
	stripAuthProxyHeaders(outgoing.Header)
	framedPreview := previewFrameOrigin != "" && loadsIntoAFrame(r)
	if framedPreview && r.Method == http.MethodGet {
		askForAWholePage(outgoing.Header)
	}

	if len(requestBody) > 0 {
		outgoing.Body = io.NopCloser(bytes.NewReader(requestBody))
		outgoing.ContentLength = int64(len(requestBody))
	} else if hasRequestBody(r.Method) {
		outgoing.Body = r.Body
	}

	resp, err := s.transport.RoundTrip(outgoing)
	if err != nil {
		return appProxyResult{}, err
	}

	headers := filterResponseHeaders(resp.Header, false)
	if previewFrameOrigin != "" && strings.Contains(resp.Header.Get("Content-Type"), "text/html") {
		varyByFrameDestination(headers)
	}

	if resp.StatusCode >= http.StatusBadRequest {
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			return appProxyResult{}, err
		}

		if isK8sPodError(body) {
			return appProxyResult{restart: true}, nil
		}
		served := body
		if framedPreview && takesTheReporter(resp.Header.Get("Content-Type")) {
			served = withPreviewReporter(body, previewFrameOf(r, previewFrameOrigin))
		}

		result := appProxyResult{
			statusCode:   resp.StatusCode,
			headers:      headers,
			body:         served,
			responseSize: int64(len(served)),
		}
		if captureBody {
			result.responseBody = truncate(string(body), bodyLimit)
		}
		return result, nil
	}

	contentType := resp.Header.Get("Content-Type")
	upstreamPath := targetURL.Path
	rewritesUpstreamPath := upstreamPath != "/" && strings.Contains(contentType, "text/html")
	reportsPreviewLocation := framedPreview && takesTheReporter(contentType)

	if reportsPreviewLocation && !rewritesUpstreamPath {
		stream, err := streamWithPreviewReporter(resp.Body, previewFrameOf(r, previewFrameOrigin))
		if err != nil {
			return appProxyResult{}, err
		}
		return appProxyResult{
			statusCode:  resp.StatusCode,
			headers:     headers,
			stream:      stream,
			contentType: contentType,
		}, nil
	}

	if rewritesUpstreamPath {
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			return appProxyResult{}, err
		}

		rewritten := body
		if rewritesUpstreamPath {
			rewritten = bytes.ReplaceAll(rewritten, []byte(upstreamPath), nil)
		}
		if reportsPreviewLocation {
			rewritten = withPreviewReporter(rewritten, previewFrameOf(r, previewFrameOrigin))
		}
		result := appProxyResult{
			statusCode:   resp.StatusCode,
			headers:      headers,
			body:         rewritten,
			responseSize: int64(len(rewritten)),
		}
		if captureBody {
			result.responseBody = truncate(string(body), bodyLimit)
		}
		return result, nil
	}

	return appProxyResult{
		statusCode:  resp.StatusCode,
		headers:     headers,
		stream:      resp.Body,
		contentType: contentType,
	}, nil
}

type reverseProxyOptions struct {
	dropAcceptEncoding bool
	stripFrameHeaders  bool
	stripOriginUpgrade bool
	stripUserIdentity  bool
}

func (s *Server) serveReverseProxy(
	w http.ResponseWriter,
	r *http.Request,
	projectID string,
	targetURL *url.URL,
	options reverseProxyOptions,
) {
	proxy := &httputil.ReverseProxy{
		Transport:     s.transport,
		FlushInterval: -1,
		BufferPool:    s.bufferPool,
		Rewrite: func(proxyRequest *httputil.ProxyRequest) {
			proxyRequest.Out.URL.Scheme = targetURL.Scheme
			proxyRequest.Out.URL.Host = targetURL.Host
			proxyRequest.Out.URL.Path = targetURL.Path
			proxyRequest.Out.URL.RawPath = targetURL.RawPath
			proxyRequest.Out.URL.RawQuery = targetURL.RawQuery
			proxyRequest.Out.Host = localHostOf(targetURL)
			passThroughForwardedHeaders(proxyRequest.Out.Header, proxyRequest.In.Header)
			stripAuthProxyHeaders(proxyRequest.Out.Header)
			if options.stripUserIdentity {
				stripUserIdentityHeaders(proxyRequest.Out.Header)
			}
			if options.dropAcceptEncoding {
				proxyRequest.Out.Header.Del("Accept-Encoding")
			}
			if options.stripOriginUpgrade && isUpgradeRequest(proxyRequest.In) {
				proxyRequest.Out.Header.Del("Origin")
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			sanitizeReverseProxyHeaders(resp.Header, options.stripFrameHeaders)
			if resp.StatusCode < http.StatusBadRequest {
				return nil
			}

			body, err := io.ReadAll(resp.Body)
			if err != nil {
				return err
			}

			_ = resp.Body.Close()

			if isK8sPodError(body) {
				restart, reportErr := s.reportFailure(resp.Request.Context(), projectID)
				if reportErr != nil {
					slog.Error("proxy failure reporting failed", "projectId", projectID, "error", reportErr.Error())
					restart = false
				}

				if restart {
					mutateResponse(resp, http.StatusServiceUnavailable, restartingBody)
					resp.Header.Set(retryAfterHeader, strconv.Itoa(restartRetryAfterSeconds))
				} else {
					mutateResponse(resp, http.StatusBadGateway, badGatewayBody)
				}
				return nil
			}

			resp.Body = io.NopCloser(bytes.NewReader(body))
			resp.ContentLength = int64(len(body))
			resp.Header.Set("Content-Length", strconv.Itoa(len(body)))
			return nil
		},
		ErrorHandler: func(rw http.ResponseWriter, req *http.Request, err error) {
			if req.Context().Err() != nil {
				return
			}

			slog.Error("reverse proxy error", "projectId", projectID, "error", err.Error())
			s.sendFailureResponse(rw, req, projectID)
		},
	}

	proxy.ServeHTTP(w, r)
}

// readRequestBody prepares the request body for the App and returns what the
// request log keeps of it, read once the exchange is over.
func (s *Server) readRequestBody(r *http.Request, captureBody bool, bodyLimit int) ([]byte, func() string, error) {
	if !hasRequestBody(r.Method) {
		return nil, noLoggedBody, nil
	}

	// When body capture is disabled (logging off or metadata-only) there is no
	// reason to buffer the request: stream it straight through so large uploads
	// and long-lived requests never accumulate in proxy memory.
	if !captureBody {
		return nil, noLoggedBody, nil
	}

	if !shouldBufferRequest(r.Header, s.cfg.RequestBufferLimit) {
		return nil, noLoggedBody, nil
	}

	// A body of unknown length (chunked) could be any size and may never end,
	// so it is never buffered: it streams to the App and the log keeps only
	// the prefix that passed through, as for responses.
	if r.Header.Get("Content-Length") == "" {
		capturer := newCapturingReader(r.Body, bodyLimit)
		r.Body = teedBody{capturingReader: capturer, Closer: r.Body}
		return nil, capturer.captured, nil
	}

	body, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, noLoggedBody, err
	}

	r.Body = io.NopCloser(bytes.NewReader(body))

	logged := truncate(string(body), bodyLimit)
	return body, func() string { return logged }, nil
}

func noLoggedBody() string { return "" }

func extractAgentProject(path string) (string, string, bool) {
	const prefix = "/api/proxy/"
	if !strings.HasPrefix(path, prefix) {
		return "", "", false
	}

	trimmed := strings.TrimPrefix(path, prefix)
	parts := strings.SplitN(trimmed, "/", 2)
	if len(parts) == 0 || !projectIDPattern.MatchString(parts[0]) {
		return "", "", false
	}

	if len(parts) == 1 {
		return parts[0], "/", true
	}

	return parts[0], "/" + parts[1], true
}

func extractProjectIDFromHost(host string) string {
	subdomain := firstHostLabel(host)
	if !projectIDPattern.MatchString(subdomain) {
		return ""
	}

	return subdomain
}

func firstHostLabel(host string) string {
	if parsedHost, _, err := net.SplitHostPort(host); err == nil {
		host = parsedHost
	}

	return strings.Split(host, ".")[0]
}

func buildTargetURL(upstream string, requestPath string, rawQuery string) (*url.URL, error) {
	base, err := url.Parse(upstream)
	if err != nil {
		return nil, err
	}

	target := *base
	target.Path = joinURLPath(base.Path, requestPath)
	target.RawPath = target.Path
	target.RawQuery = rawQuery
	return &target, nil
}

func joinURLPath(basePath string, requestPath string) string {
	if requestPath == "" {
		requestPath = "/"
	}

	switch {
	case strings.HasSuffix(basePath, "/") && strings.HasPrefix(requestPath, "/"):
		return basePath + requestPath[1:]
	case !strings.HasSuffix(basePath, "/") && !strings.HasPrefix(requestPath, "/"):
		return basePath + "/" + requestPath
	default:
		return basePath + requestPath
	}
}

func localHostOf(target *url.URL) string {
	return "localhost:" + target.Port()
}

func pathOrSlash(path string) string {
	if path == "" {
		return "/"
	}

	return path
}

func hasRequestBody(method string) bool {
	return method != http.MethodGet && method != http.MethodHead
}

func shouldBufferRequest(headers http.Header, limit int64) bool {
	contentType := headers.Get("Content-Type")
	if strings.Contains(contentType, "multipart") {
		return false
	}

	contentLength, err := strconv.ParseInt(headers.Get("Content-Length"), 10, 64)
	if err != nil || contentLength <= 0 {
		return true
	}

	return contentLength <= limit
}

func copyRequestHeaders(source http.Header, dropAcceptEncoding bool) http.Header {
	target := make(http.Header, len(source))

	for key, values := range source {
		lower := strings.ToLower(key)
		if isHopByHopHeader(lower) {
			continue
		}
		if dropAcceptEncoding && lower == "accept-encoding" {
			continue
		}

		for _, value := range values {
			target.Add(key, value)
		}
	}

	return target
}

func passThroughForwardedHeaders(out http.Header, in http.Header) {
	for _, name := range []string{"X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "Forwarded", "X-Forwarded"} {
		if vals := in.Values(name); len(vals) > 0 {
			out[name] = append([]string(nil), vals...)
		}
	}
}

func isHopByHopHeader(name string) bool {
	switch name {
	case "connection", "proxy-connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host":
		return true
	default:
		return false
	}
}

var authProxyHeaders = []string{
	"X-Forwarded-Access-Token",
	"X-Forwarded-Id-Token",
	"X-Forwarded-Refresh-Token",
	"X-Auth-Request-Access-Token",
	"X-Auth-Request-Redirect",
}

var forwardedIdentityHeaders = []string{
	"X-Forwarded-User",
	"X-Forwarded-Email",
	"X-Forwarded-Preferred-Username",
	"X-Forwarded-Groups",
	"X-Auth-Request-User",
	"X-Auth-Request-Email",
	"X-Auth-Request-Preferred-Username",
	"X-Auth-Request-Groups",
}

func stripAuthProxyHeaders(headers http.Header) {
	for _, name := range authProxyHeaders {
		headers.Del(name)
	}
}

func stripUserIdentityHeaders(headers http.Header) {
	headers.Del("Cookie")
	headers.Del("Authorization")
	for _, name := range forwardedIdentityHeaders {
		headers.Del(name)
	}
}

func sanitizeReverseProxyHeaders(headers http.Header, stripFrameHeaders bool) {
	stripReservedHeaders(headers)
	dropPlatformSetCookies(headers)
	headers.Del("Transfer-Encoding")
	if stripFrameHeaders {
		headers.Del("Content-Length")
		headers.Del("Content-Encoding")
		headers.Del("X-Frame-Options")
		headers.Del("Content-Security-Policy")
	}
}

func filterResponseHeaders(source http.Header, stripFrameHeaders bool) http.Header {
	target := make(http.Header, len(source))

	for key, values := range source {
		lower := strings.ToLower(key)
		if strings.HasPrefix(lower, reservedHeaderPrefix) || lower == "transfer-encoding" || lower == "content-length" {
			continue
		}
		if stripFrameHeaders && (lower == "content-encoding" || lower == "x-frame-options" || lower == "content-security-policy") {
			continue
		}

		for _, value := range values {
			target.Add(key, value)
		}
	}

	dropPlatformSetCookies(target)
	return target
}

func mutateResponse(resp *http.Response, statusCode int, body []byte) {
	resp.StatusCode = statusCode
	resp.Status = fmt.Sprintf("%d %s", statusCode, http.StatusText(statusCode))
	resp.Header = make(http.Header)
	resp.Header.Set("Content-Type", "application/json")
	resp.Header.Set("Content-Length", strconv.Itoa(len(body)))
	resp.ContentLength = int64(len(body))
	resp.Body = io.NopCloser(bytes.NewReader(body))
}

func (s *Server) writeStateResponse(w http.ResponseWriter, r *http.Request, state string) {
	switch state {
	case "starting":
		s.writeRestarting(w, r)
	case "disabled":
		s.writeError(w, r, turnedOff)
	case "failed":
		s.writeError(w, r, failedToStart)
	default:
		s.writeError(w, r, unresponsive)
	}
}

func (s *Server) writeStatusError(w http.ResponseWriter, r *http.Request, statusErr *backend.StatusError) {
	if statusErr.StatusCode == http.StatusNotFound {
		s.writeError(w, r, notFound)
		return
	}
	if statusErr.StatusCode >= http.StatusInternalServerError && s.servesPage(r) {
		writePage(w, unresponsive)
		return
	}

	contentType := "application/json"
	if !json.Valid(statusErr.Body) {
		contentType = "text/plain; charset=utf-8"
	}

	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(statusErr.StatusCode)
	if len(statusErr.Body) > 0 {
		_, _ = w.Write(statusErr.Body)
	}
}

func writeJSONStatus(w http.ResponseWriter, statusCode int, body []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(statusCode)
	_, _ = w.Write(body)
}

func (s *Server) writeRestarting(w http.ResponseWriter, r *http.Request) {
	w.Header().Set(retryAfterHeader, strconv.Itoa(restartRetryAfterSeconds))
	s.writeError(w, r, restarting)
}

func writeHeaderMap(target http.Header, source http.Header) {
	for key, values := range source {
		for _, value := range values {
			target.Add(key, value)
		}
	}
}

func setCORSHeaders(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if origin == "" {
		origin = "*"
	}

	w.Header().Set("Access-Control-Allow-Origin", origin)
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, PATCH, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "content-type, authorization")
	w.Header().Set("Access-Control-Allow-Credentials", "true")
}

func copyBuffer(dst io.Writer, src io.Reader, pool *bufferpool.Pool) (int64, error) {
	buf := pool.Get()
	defer pool.Put(buf)
	return io.CopyBuffer(dst, src, buf)
}

func isTextContent(contentType string) bool {
	return strings.Contains(contentType, "application/json") ||
		strings.Contains(contentType, "text/") ||
		strings.Contains(contentType, "application/xml") ||
		strings.Contains(contentType, "application/javascript")
}

func isK8sPodError(body []byte) bool {
	var payload struct {
		Kind   string `json:"kind"`
		Status string `json:"status"`
	}

	if err := json.Unmarshal(body, &payload); err != nil {
		return false
	}

	return payload.Kind == "Status" && payload.Status == "Failure"
}

func isUpgradeRequest(r *http.Request) bool {
	return headerContainsToken(r.Header, "Connection", "upgrade") && r.Header.Get("Upgrade") != ""
}

func headerContainsToken(headers http.Header, key string, token string) bool {
	for _, value := range headers.Values(key) {
		for _, part := range strings.Split(value, ",") {
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return true
			}
		}
	}

	return false
}

func sourceIP(r *http.Request) string {
	if realIP := r.Header.Get("X-Real-Ip"); realIP != "" {
		return realIP
	}

	if forwardedFor := r.Header.Get("X-Forwarded-For"); forwardedFor != "" {
		first := strings.Split(forwardedFor, ",")[0]
		return strings.TrimSpace(first)
	}

	remoteIP, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return remoteIP
	}

	return r.RemoteAddr
}

func truncate(value string, limit int) string {
	if limit <= 0 || len(value) <= limit {
		return value
	}

	return value[:limit]
}

// sensitiveLogHeaders are never written to the request log in clear text. They
// carry credentials or session material that must not be persisted to the
// per-project SQLite log.
var sensitiveLogHeaders = map[string]struct{}{
	"authorization":               {},
	"proxy-authorization":         {},
	"cookie":                      {},
	"set-cookie":                  {},
	"x-api-key":                   {},
	"x-forwarded-access-token":    {},
	"x-forwarded-id-token":        {},
	"x-forwarded-refresh-token":   {},
	"x-auth-request-access-token": {},
	"x-proxy-control-token":       {},
}

// loggedIdentityHeaders are the reserved headers whose values the request log
// keeps: the forwarded visitor's ids, debugging signal like X-Oidc-Subject.
// Only acceptForwarding can have left them on a request, and every other
// reserved header, the forwarded access token among them, is redacted.
var loggedIdentityHeaders = map[string]struct{}{
	strings.ToLower(forwardedUserIDHeader): {},
	strings.ToLower(objectIDHeader):        {},
	strings.ToLower(directoryIDHeader):     {},
}

func jsonHeader(headers http.Header) string {
	if len(headers) == 0 {
		return ""
	}

	payload := make(map[string]string, len(headers))
	for key := range headers {
		lower := strings.ToLower(key)
		_, sensitive := sensitiveLogHeaders[lower]
		_, identity := loggedIdentityHeaders[lower]
		if sensitive || (strings.HasPrefix(lower, reservedHeaderPrefix) && !identity) {
			payload[key] = "[redacted]"
			continue
		}
		payload[key] = headers.Get(key)
	}

	encoded, err := json.Marshal(payload)
	if err != nil {
		return ""
	}

	return string(encoded)
}

func authSignature(headers http.Header) string {
	hash := sha1.New()
	for _, name := range backend.ForwardedIdentityCacheHeaders {
		value := headers.Get(name)
		_, _ = fmt.Fprintf(hash, "%d:%s", len(value), value)
	}
	gateway := backend.GatewayBearer(headers)
	_, _ = fmt.Fprintf(hash, "%d:%s", len(gateway), gateway)
	return hex.EncodeToString(hash.Sum(nil))
}
