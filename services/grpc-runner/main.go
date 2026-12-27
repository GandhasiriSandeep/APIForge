// Command grpc-runner calls gRPC methods on behalf of the Core API. It has no
// sign-in of its own: only the Core API may reach it, which a NetworkPolicy enforces.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

// The Core API accepts requests up to this size.
const maxRequestBytes = 25 << 20

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	slog.SetDefault(log)
	open, err := parsePrefixes(os.Getenv("OPEN_PRIVATE_CIDRS"))
	if err != nil {
		log.Error("OPEN_PRIVATE_CIDRS is not a list of address ranges", "err", err)
		os.Exit(1)
	}
	r := &runner{
		guard:    guard{open: open},
		timeout:  time.Duration(number("TIMEOUT_MS", 30_000)) * time.Millisecond,
		maxBytes: number("MAX_RESPONSE_BYTES", 5<<20),
	}
	server := &http.Server{Addr: ":" + strconv.Itoa(number("PORT", 4002)), Handler: newHandler(r), ReadHeaderTimeout: 10 * time.Second}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	go func() {
		log.Info("gRPC runner listening", "address", server.Addr, "openPrivateCidrs", os.Getenv("OPEN_PRIVATE_CIDRS"))
		if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			log.Error("Could not listen", "err", err)
			os.Exit(1)
		}
	}()
	<-ctx.Done()
	// Requests in progress may finish: each one ends within the timeout.
	ending, cancel := context.WithTimeout(context.Background(), r.timeout+5*time.Second)
	defer cancel()
	server.Shutdown(ending)
}

func newHandler(r *runner) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("POST /describe", func(w http.ResponseWriter, req *http.Request) {
		var body describeRequest
		if !read(w, req, &body) {
			return
		}
		services, err := r.describe(req.Context(), body)
		if err != nil {
			reply(w, http.StatusOK, failed(err, 0))
			return
		}
		reply(w, http.StatusOK, map[string]any{"outcome": "described", "services": services})
	})
	mux.HandleFunc("POST /execute", func(w http.ResponseWriter, req *http.Request) {
		var body executeRequest
		if !read(w, req, &body) {
			return
		}
		started := time.Now()
		answer, err := r.execute(req.Context(), body)
		if err != nil {
			reply(w, http.StatusOK, failed(err, time.Since(started)))
			return
		}
		reply(w, http.StatusOK, answer)
	})
	return mux
}

// failed is an answer too: the target could not be called, but the runner works.
func failed(err error, took time.Duration) map[string]any {
	f := &failure{"request_failed", "The request failed"}
	if !errors.As(err, &f) {
		slog.Error("Unexpected failure", "err", err)
	}
	return map[string]any{"outcome": "error", "code": f.Code, "message": f.Message, "timeMs": took.Milliseconds()}
}

func read(w http.ResponseWriter, req *http.Request, into any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, maxRequestBytes)).Decode(into); err != nil {
		reply(w, http.StatusBadRequest, map[string]any{"error": failure{"invalid_request", err.Error()}})
		return false
	}
	return true
}

func reply(w http.ResponseWriter, code int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(body)
}

func number(name string, fallback int) int {
	text := os.Getenv(name)
	if text == "" {
		return fallback
	}
	n, err := strconv.Atoi(text)
	if err != nil || n <= 0 {
		slog.Error(name + " has to be a positive whole number")
		os.Exit(1)
	}
	return n
}
