package main

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"net"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"syscall"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
)

// failure is why no answer arrived, in words for the person who sent the request.
type failure struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (f *failure) Error() string { return f.Message }

type endpoint struct {
	address string
	secure  bool
}

var scheme = regexp.MustCompile(`(?i)^[a-z][a-z0-9+.-]*://`)

// parseTarget reads "host:port". Port 443 and grpcs:// mean TLS, any other port does not.
func parseTarget(text string) (endpoint, error) {
	text = strings.TrimSpace(text)
	invalid := &failure{"invalid_request", `"` + text + `" is not a valid address. Write it as host:port`}
	hasScheme := scheme.MatchString(text)
	if !hasScheme {
		text = "none://" + text
	}
	parsed, err := url.Parse(text)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil {
		return endpoint{}, invalid
	}
	if strings.Trim(parsed.Path, "/") != "" || parsed.RawQuery != "" {
		return endpoint{}, &failure{"invalid_request", "The address of a gRPC server has no path. Choose the method under Service"}
	}
	port, secure := parsed.Port(), false
	switch parsed.Scheme {
	case "none":
		if port == "" {
			port = "443"
		}
		secure = port == "443"
	case "grpcs", "https":
		secure = true
		if port == "" {
			port = "443"
		}
	case "grpc", "http":
		if port == "" {
			port = "80"
		}
	default:
		return endpoint{}, &failure{"invalid_request", "Use grpc:// or grpcs://, not " + parsed.Scheme + "://"}
	}
	return endpoint{net.JoinHostPort(parsed.Hostname(), port), secure}, nil
}

// connection remembers why dialing failed, which gRPC only reports as text.
type connection struct {
	*grpc.ClientConn
	secure bool
	mu     sync.Mutex
	err    error
}

func (r *runner) connect(target string) (*connection, error) {
	to, err := parseTarget(target)
	if err != nil {
		return nil, err
	}
	c := &connection{secure: to.secure}
	security := insecure.NewCredentials()
	if to.secure {
		security = credentials.NewTLS(&tls.Config{MinVersion: tls.VersionTLS12})
	}
	c.ClientConn, err = grpc.NewClient("passthrough:///"+to.address,
		grpc.WithTransportCredentials(security),
		grpc.WithContextDialer(func(ctx context.Context, address string) (net.Conn, error) {
			conn, err := r.guard.dial(ctx, address)
			c.mu.Lock()
			c.err = err
			c.mu.Unlock()
			return conn, err
		}),
		grpc.WithNoProxy(),
		grpc.WithDisableServiceConfig(),
		grpc.WithUserAgent("APIForge"),
		grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(r.maxBytes)),
	)
	if err != nil {
		return nil, &failure{"invalid_request", err.Error()}
	}
	return c, nil
}

// explain returns why there is no connection, or nil when err came from the server itself.
func (c *connection) explain(err error) *failure {
	c.mu.Lock()
	dialing := c.err
	c.mu.Unlock()

	var blocked blockedAddressError
	var dns *net.DNSError
	switch text := err.Error(); {
	case errors.As(dialing, &blocked):
		return &failure{"blocked_address", blocked.address + " is on a private network that APIForge may not reach"}
	case errors.As(dialing, &dns):
		return &failure{"host_not_found", "Could not find that host. Check the address for typos."}
	case errors.Is(dialing, syscall.ECONNREFUSED):
		return &failure{"connection_refused", "The server refused the connection. Check the port and that it is running."}
	case dialing != nil:
		return &failure{"unreachable", "Could not reach that server"}
	case !strings.Contains(text, "connection error:"):
		return nil
	case strings.Contains(text, "first record does not look like a TLS handshake"):
		return &failure{"tls_error", "This port does not use TLS. Write grpc:// in front of the address."}
	case strings.Contains(text, "authentication handshake failed"):
		_, reason, _ := strings.Cut(text, "authentication handshake failed: ")
		return &failure{"tls_error", "Secure connection failed: " + strings.TrimRight(reason, `"`)}
	case c.secure:
		return &failure{"not_grpc", "This server does not answer as a gRPC server"}
	default:
		return &failure{"not_grpc", "This server does not answer as a gRPC server. If it uses TLS, write grpcs:// in front of the address."}
	}
}

type pair struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

var metadataKey = regexp.MustCompile(`^[0-9a-z_.-]+$`)

func toMetadata(pairs []pair) (metadata.MD, error) {
	md := metadata.MD{}
	for _, p := range pairs {
		key, value := strings.ToLower(strings.TrimSpace(p.Key)), p.Value
		if !metadataKey.MatchString(key) || strings.HasPrefix(key, "grpc-") {
			return nil, &failure{"invalid_request", `"` + p.Key + `" is not a valid name for metadata`}
		}
		if strings.HasSuffix(key, "-bin") {
			raw, err := base64.StdEncoding.DecodeString(value)
			if err != nil {
				return nil, &failure{"invalid_request", "The value of " + key + " has to be base64"}
			}
			value = string(raw)
		} else if strings.ContainsFunc(value, func(c rune) bool { return c < ' ' || c > '~' }) {
			return nil, &failure{"invalid_request", "The value of " + key + " can only have plain ASCII characters"}
		}
		// gRPC sets these itself.
		if key != "content-type" && key != "te" && key != "user-agent" {
			md.Append(key, value)
		}
	}
	return md, nil
}

func fromMetadata(sets ...metadata.MD) []pair {
	pairs := []pair{}
	for _, md := range sets {
		for _, key := range sortedKeys(md) {
			for _, value := range md[key] {
				if strings.HasSuffix(key, "-bin") {
					value = base64.StdEncoding.EncodeToString([]byte(value))
				}
				pairs = append(pairs, pair{key, value})
			}
		}
	}
	return pairs
}
