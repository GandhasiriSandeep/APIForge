package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	pb "google.golang.org/grpc/interop/grpc_testing"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/reflection"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/durationpb"
)

// target is the server that people would call.
type target struct {
	pb.UnimplementedTestServiceServer
	got metadata.MD
}

func (t *target) UnaryCall(ctx context.Context, in *pb.SimpleRequest) (*pb.SimpleResponse, error) {
	t.got, _ = metadata.FromIncomingContext(ctx)
	grpc.SetHeader(ctx, metadata.Pairs("x-id", "7", "x-raw-bin", "\x01\x02"))
	grpc.SetTrailer(ctx, metadata.Pairs("x-end", "bye"))
	if s := in.GetResponseStatus(); s != nil {
		detailed, _ := status.New(codes.Code(s.Code), s.Message).WithDetails(durationpb.New(3 * time.Second))
		return nil, detailed.Err()
	}
	return &pb.SimpleResponse{Username: "asha", Payload: &pb.Payload{Body: bytes.Repeat([]byte("x"), int(in.ResponseSize))}}, nil
}

func (t *target) StreamingOutputCall(in *pb.StreamingOutputCallRequest, out grpc.ServerStreamingServer[pb.StreamingOutputCallResponse]) error {
	for _, p := range in.ResponseParameters {
		time.Sleep(time.Duration(p.IntervalUs) * time.Microsecond)
		if err := out.Send(&pb.StreamingOutputCallResponse{Payload: &pb.Payload{Body: make([]byte, p.Size)}}); err != nil {
			return err
		}
	}
	return nil
}

func (t *target) StreamingInputCall(in grpc.ClientStreamingServer[pb.StreamingInputCallRequest, pb.StreamingInputCallResponse]) error {
	var total int32
	for {
		m, err := in.Recv()
		if err == io.EOF {
			return in.SendAndClose(&pb.StreamingInputCallResponse{AggregatedPayloadSize: total})
		} else if err != nil {
			return err
		}
		total += int32(len(m.Payload.GetBody()))
	}
}

func (t *target) FullDuplexCall(both grpc.BidiStreamingServer[pb.StreamingOutputCallRequest, pb.StreamingOutputCallResponse]) error {
	for {
		m, err := both.Recv()
		if err == io.EOF {
			return nil
		} else if err != nil {
			return err
		}
		if err := both.Send(&pb.StreamingOutputCallResponse{Payload: m.Payload}); err != nil {
			return err
		}
	}
}

const service = "grpc.testing.TestService"

// Parts of the real definition, split over two files that import each other by path.
var protos = []protoFile{
	{Name: "service.proto", Content: `syntax = "proto3"; package grpc.testing; import "shared/messages.proto";
		service TestService { rpc UnaryCall(SimpleRequest) returns (SimpleResponse); }`},
	{Name: "messages.proto", Content: `syntax = "proto3"; package grpc.testing; import "google/protobuf/timestamp.proto";
		message SimpleRequest { int32 response_size = 2; google.protobuf.Timestamp at = 99; } message SimpleResponse { string username = 2; }`},
}

func startTarget(t *testing.T, reflect bool) (*target, string) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server, impl := grpc.NewServer(), &target{}
	pb.RegisterTestServiceServer(server, impl)
	if reflect {
		reflection.Register(server)
	}
	go server.Serve(listener)
	t.Cleanup(server.Stop)
	return impl, listener.Addr().String()
}

var loopback = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")}

func newRunner(t *testing.T, open []netip.Prefix) *runner {
	t.Helper()
	return &runner{guard: guard{open: open}, timeout: 2 * time.Second, maxBytes: 100_000}
}

func post(t *testing.T, r *runner, path string, body any) (int, map[string]any) {
	t.Helper()
	encoded, _ := json.Marshal(body)
	recorder := httptest.NewRecorder()
	newHandler(r).ServeHTTP(recorder, httptest.NewRequest("POST", path, bytes.NewReader(encoded)))
	var answer map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("%s is not JSON: %v", recorder.Body, err)
	}
	return recorder.Code, answer
}

func call(t *testing.T, r *runner, request map[string]any) map[string]any {
	t.Helper()
	if request["service"] == nil {
		request["service"] = service
	}
	code, answer := post(t, r, "/execute", request)
	if code != 200 {
		t.Fatalf("status %d: %v", code, answer)
	}
	return answer
}

func data(answer map[string]any) string {
	body, _ := answer["body"].(map[string]any)
	text, _ := body["data"].(string)
	return text
}

func expect(t *testing.T, what string, got, want any) {
	t.Helper()
	g, _ := json.Marshal(got)
	w, _ := json.Marshal(want)
	if !bytes.Equal(g, w) {
		t.Errorf("%s: got %s, want %s", what, g, w)
	}
}

func hasHeader(answer map[string]any, key, value string) bool {
	list, _ := answer["headers"].([]any)
	for _, h := range list {
		if pair := h.(map[string]any); pair["key"] == key && pair["value"] == value {
			return true
		}
	}
	return false
}

func TestUnaryCallWithReflection(t *testing.T) {
	impl, address := startTarget(t, true)
	answer := call(t, newRunner(t, loopback), map[string]any{
		"url": address, "method": "UnaryCall", "message": `{"responseSize": 2}`,
		"headers": []any{map[string]any{"key": "Authorization", "value": "Bearer t"}, map[string]any{"key": "x-in-bin", "value": "AQI="}},
	})
	expect(t, "outcome", answer["outcome"], "response")
	expect(t, "protocol", answer["protocol"], "grpc")
	expect(t, "status", answer["status"], 0)
	expect(t, "status text", answer["statusText"], "OK")
	var message map[string]any
	json.Unmarshal([]byte(data(answer)), &message)
	expect(t, "username", message["username"], "asha")
	expect(t, "authorization", impl.got.Get("authorization"), []string{"Bearer t"})
	expect(t, "binary metadata", impl.got.Get("x-in-bin"), []string{"\x01\x02"})
	for key, value := range map[string]string{"x-id": "7", "x-end": "bye", "x-raw-bin": "AQI="} {
		if !hasHeader(answer, key, value) {
			t.Errorf("no %s: %s in %v", key, value, answer["headers"])
		}
	}
}

func TestErrorStatusIsAnAnswer(t *testing.T) {
	_, address := startTarget(t, true)
	answer := call(t, newRunner(t, loopback), map[string]any{
		"url": "grpc://" + address, "method": "UnaryCall", "message": `{"responseStatus": {"code": 5, "message": "no such user"}}`,
	})
	expect(t, "outcome", answer["outcome"], "response")
	expect(t, "status", answer["status"], 5)
	expect(t, "status text", answer["statusText"], "NOT_FOUND")
	expect(t, "message", answer["message"], "no such user")
	if !strings.Contains(data(answer), "3s") {
		t.Errorf("no details in %q", data(answer))
	}
}

func TestStreams(t *testing.T) {
	_, address := startTarget(t, true)
	r := newRunner(t, loopback)
	count := func(answer map[string]any) int {
		var list []any
		if err := json.Unmarshal([]byte(data(answer)), &list); err != nil {
			t.Fatalf("not a list: %v", answer)
		}
		return len(list)
	}
	out := call(t, r, map[string]any{"url": address, "method": "StreamingOutputCall", "message": `{"responseParameters": [{"size": 1}, {"size": 2}, {"size": 3}]}`})
	expect(t, "server stream", count(out), 3)
	in := call(t, r, map[string]any{"url": address, "method": "StreamingInputCall", "message": `[{"payload": {"body": "AAAA"}}, {"payload": {"body": "AAAA"}}]`})
	if !strings.Contains(data(in), `"aggregatedPayloadSize":6`) {
		t.Errorf("client stream: %v", in)
	}
	both := call(t, r, map[string]any{"url": address, "method": "FullDuplexCall", "message": `[{}, {}]`})
	expect(t, "both ways", count(both), 2)

	// What arrived before the time was up is still shown.
	slow := call(t, r, map[string]any{"url": address, "method": "StreamingOutputCall", "message": `{"responseParameters": [{"size": 1}, {"size": 1, "intervalUs": 9000000}]}`})
	expect(t, "slow stream", count(slow), 1)
	expect(t, "slow status", slow["statusText"], "DEADLINE_EXCEEDED")

	long := call(t, r, map[string]any{"url": address, "method": "StreamingOutputCall", "message": `{"responseParameters": [{"size": 60000}, {"size": 60000}, {"size": 60000}]}`})
	expect(t, "truncated", long["truncated"], true)
	expect(t, "long stream", count(long), 1)
}

func TestProtoFiles(t *testing.T) {
	_, address := startTarget(t, false)
	r := newRunner(t, loopback)
	_, without := post(t, r, "/describe", map[string]any{"url": address})
	expect(t, "code", without["code"], "no_reflection")

	// Works without reaching the server at all.
	_, described := post(t, r, "/describe", map[string]any{"url": "", "protos": protos})
	expect(t, "services", described["services"], []any{map[string]any{"name": service, "methods": []any{map[string]any{
		"name": "UnaryCall", "clientStreaming": false, "serverStreaming": false, "example": "{\n  \"responseSize\": 0,\n  \"at\": \"2026-01-01T00:00:00Z\"\n}",
	}}}})
	answer := call(t, r, map[string]any{"url": address, "method": "UnaryCall", "message": "", "protos": protos})
	expect(t, "answer", data(answer), `{"username":"asha"}`)

	_, broken := post(t, r, "/describe", map[string]any{"protos": []protoFile{{Name: "a.proto", Content: "syntax = \"proto3\"; message {"}}})
	expect(t, "code", broken["code"], "invalid_proto")
	if message := broken["message"].(string); !strings.Contains(message, "a.proto:1") {
		t.Errorf("does not say where: %s", message)
	}
	_, missing := post(t, r, "/describe", map[string]any{"protos": protos[:1]})
	if message := missing["message"].(string); !strings.Contains(message, "shared/messages.proto") {
		t.Errorf("does not say what is missing: %s", message)
	}
}

func TestDescribeWithReflection(t *testing.T) {
	_, address := startTarget(t, true)
	_, described := post(t, newRunner(t, loopback), "/describe", map[string]any{"url": address})
	services := described["services"].([]any)
	expect(t, "number of services", len(services), 1)
	for _, m := range services[0].(map[string]any)["methods"].([]any) {
		if m := m.(map[string]any); m["name"] == "FullDuplexCall" {
			expect(t, "streaming", []any{m["clientStreaming"], m["serverStreaming"]}, []any{true, true})
			if !strings.HasPrefix(m["example"].(string), "[") {
				t.Errorf("the example of a stream is a list: %s", m["example"])
			}
			return
		}
	}
	t.Error("FullDuplexCall is not listed")
}

func TestExplainsWhatWentWrong(t *testing.T) {
	_, address := startTarget(t, true)
	web := httptest.NewServer(http.NotFoundHandler())
	defer web.Close()
	closed, _ := net.Listen("tcp", "127.0.0.1:0")
	closed.Close()
	r := newRunner(t, loopback)
	for name, c := range map[string]struct {
		request map[string]any
		code    string
	}{
		"nothing listens":   {map[string]any{"url": closed.Addr().String()}, "connection_refused"},
		"unknown host":      {map[string]any{"url": "nothing.invalid:443"}, "host_not_found"},
		"not a gRPC server": {map[string]any{"url": web.Listener.Addr().String()}, "not_grpc"},
		"TLS expected":      {map[string]any{"url": "grpcs://" + address}, "tls_error"},
		"other scheme":      {map[string]any{"url": "ftp://" + address}, "invalid_request"},
		"path":              {map[string]any{"url": address + "/orders"}, "invalid_request"},
		"bad message":       {map[string]any{"url": address, "message": `{"nope": 1}`}, "invalid_message"},
		"unknown method":    {map[string]any{"url": address, "method": "Nope"}, "unknown_method"},
		"unknown service":   {map[string]any{"url": address, "service": "x.Nope"}, "unknown_method"},
		"bad metadata":      {map[string]any{"url": address, "headers": []any{map[string]any{"key": "a b", "value": "1"}}}, "invalid_request"},
	} {
		t.Run(name, func(t *testing.T) {
			if c.request["method"] == nil {
				c.request["method"] = "UnaryCall"
			}
			answer := call(t, r, c.request)
			expect(t, "outcome", answer["outcome"], "error")
			expect(t, "code", answer["code"], c.code)
			if answer["message"] == "" {
				t.Error("no message")
			}
		})
	}
}

func TestPrivateAddressesAreBlocked(t *testing.T) {
	_, address := startTarget(t, true)
	_, port, _ := net.SplitHostPort(address)
	r := newRunner(t, nil)
	for _, host := range []string{"127.0.0.1", "localhost", "[::ffff:127.0.0.1]", "169.254.169.254", "10.1.2.3"} {
		answer := call(t, r, map[string]any{"url": host + ":" + port, "method": "UnaryCall"})
		expect(t, host, answer["code"], "blocked_address")
	}
	for ip, want := range map[string]bool{"8.8.8.8": true, "::1": false, "fd00::1": false, "64:ff9b::a00:1": false, "2606:4700::1": true, "::ffff:10.0.0.1": false, "fe80::1%eth0": false} {
		if got := (guard{}).allows(netip.MustParseAddr(ip)); got != want {
			t.Errorf("%s: got %v", ip, got)
		}
	}
}

func TestTargets(t *testing.T) {
	for text, want := range map[string]endpoint{
		"api.x.test":           {"api.x.test:443", true},
		"api.x.test:443":       {"api.x.test:443", true},
		"api.x.test:50051":     {"api.x.test:50051", false},
		"grpcs://api.x.test:1": {"api.x.test:1", true},
		" https://api.x.test/": {"api.x.test:443", true},
		"grpc://api.x.test":    {"api.x.test:80", false},
		"[::1]:50051":          {"[::1]:50051", false},
	} {
		got, err := parseTarget(text)
		if err != nil || got != want {
			t.Errorf("%s: got %v, %v", text, got, err)
		}
	}
}

func TestRefusesWhatIsNotARequest(t *testing.T) {
	recorder := httptest.NewRecorder()
	newHandler(newRunner(t, nil)).ServeHTTP(recorder, httptest.NewRequest("POST", "/execute", strings.NewReader("{")))
	expect(t, "status", recorder.Code, 400)
	recorder = httptest.NewRecorder()
	newHandler(newRunner(t, nil)).ServeHTTP(recorder, httptest.NewRequest("GET", "/health", nil))
	expect(t, "health", recorder.Code, 200)
}
