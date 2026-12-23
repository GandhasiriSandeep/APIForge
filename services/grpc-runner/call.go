package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strings"
	"time"
	"unicode"

	"google.golang.org/genproto/googleapis/rpc/code"
	_ "google.golang.org/genproto/googleapis/rpc/errdetails" // So that these can be shown as JSON.
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"
	"google.golang.org/protobuf/types/dynamicpb"
)

type runner struct {
	guard    guard
	timeout  time.Duration
	maxBytes int
}

type describeRequest struct {
	URL     string      `json:"url"`
	Headers []pair      `json:"headers"`
	Protos  []protoFile `json:"protos"`
}

type methodInfo struct {
	Name            string `json:"name"`
	ClientStreaming bool   `json:"clientStreaming"`
	ServerStreaming bool   `json:"serverStreaming"`
	Example         string `json:"example"`
}

type serviceInfo struct {
	Name    string       `json:"name"`
	Methods []methodInfo `json:"methods"`
}

// describe lists the services in the .proto files, or those that the server names itself.
func (r *runner) describe(ctx context.Context, request describeRequest) ([]serviceInfo, error) {
	ctx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()
	var found []protoreflect.ServiceDescriptor
	if len(request.Protos) > 0 {
		var err error
		if found, err = compile(ctx, request.Protos); err != nil {
			return nil, err
		}
	} else {
		md, err := toMetadata(request.Headers)
		if err != nil {
			return nil, err
		}
		conn, err := r.connect(request.URL)
		if err != nil {
			return nil, err
		}
		defer conn.Close()
		if found, err = reflectServices(metadata.NewOutgoingContext(ctx, md), conn, ""); err != nil {
			return nil, err
		}
	}

	services := []serviceInfo{}
	for _, s := range found {
		info := serviceInfo{Name: string(s.FullName()), Methods: []methodInfo{}}
		for i := range s.Methods().Len() {
			m := s.Methods().Get(i)
			info.Methods = append(info.Methods, methodInfo{string(m.Name()), m.IsStreamingClient(), m.IsStreamingServer(), exampleOf(m)})
		}
		services = append(services, info)
	}
	return services, nil
}

type executeRequest struct {
	describeRequest
	Service string `json:"service"`
	Method  string `json:"method"`
	// JSON: one message, or a list of them when the method takes a stream.
	Message string `json:"message"`
}

type responseBody struct {
	Encoding string `json:"encoding"`
	Data     string `json:"data"`
}

// response has the shape of the HTTP runner's, so that both are kept and shown alike.
type response struct {
	Outcome    string `json:"outcome"`
	Protocol   string `json:"protocol"`
	Status     int    `json:"status"`
	StatusText string `json:"statusText"`
	// What the server said about an error.
	Message string `json:"message,omitempty"`
	// The metadata before and after the messages.
	Headers   []pair       `json:"headers"`
	Body      responseBody `json:"body"`
	Truncated bool         `json:"truncated"`
	SizeBytes int          `json:"sizeBytes"`
	TimeMs    int64        `json:"timeMs"`
	URL       string       `json:"url"`
	Redirects int          `json:"redirects"`
}

// execute calls a method. An error status is an answer like any other; the
// error is only for calls that got none.
func (r *runner) execute(parent context.Context, request executeRequest) (*response, error) {
	ctx, cancel := context.WithTimeout(parent, r.timeout)
	defer cancel()
	md, err := toMetadata(request.Headers)
	if err != nil {
		return nil, err
	}
	ctx = metadata.NewOutgoingContext(ctx, md)
	conn, err := r.connect(request.URL)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	method, err := findMethod(ctx, conn, request)
	if err != nil {
		return nil, err
	}
	types := resolver{dynamicpb.NewTypes(filesOf(method.Parent().(protoreflect.ServiceDescriptor)))}
	messages, err := readMessages(request.Message, method, types)
	if err != nil {
		return nil, err
	}

	started := time.Now()
	answer := &response{Outcome: "response", Protocol: "grpc", URL: request.URL}
	received, stream, err := r.converse(ctx, conn, method, messages, answer)
	if err != nil {
		if f := conn.explain(err); f != nil {
			return nil, f
		}
	}
	if parent.Err() != nil {
		return nil, &failure{"cancelled", "The request was cancelled"}
	}
	if ctx.Err() != nil && len(received) == 0 {
		return nil, &failure{"timeout", fmt.Sprintf("No complete response within %g seconds", r.timeout.Seconds())}
	}

	result := status.Convert(err)
	answer.Status, answer.StatusText, answer.Message = int(result.Code()), statusName(result.Code()), result.Message()
	if answer.Truncated {
		answer.Message = "Stopped, because the response is too long. Only its start is shown."
	} else if ctx.Err() != nil {
		answer.Message = fmt.Sprintf("Stopped after %g seconds. The messages until then are shown.", r.timeout.Seconds())
	}
	answer.Headers = []pair{}
	if stream != nil {
		header, _ := stream.Header()
		answer.Headers = fromMetadata(header, stream.Trailer())
	}
	if answer.Body, err = bodyOf(received, method.IsStreamingServer(), result, types); err != nil {
		return nil, err
	}
	answer.TimeMs = time.Since(started).Milliseconds()
	return answer, nil
}

func findMethod(ctx context.Context, conn *connection, request executeRequest) (protoreflect.MethodDescriptor, error) {
	var services []protoreflect.ServiceDescriptor
	var err error
	if len(request.Protos) > 0 {
		services, err = compile(ctx, request.Protos)
	} else {
		services, err = reflectServices(ctx, conn, request.Service)
	}
	if err != nil {
		return nil, err
	}
	for _, s := range services {
		if m := s.Methods().ByName(protoreflect.Name(request.Method)); m != nil && string(s.FullName()) == request.Service {
			return m, nil
		}
	}
	return nil, &failure{"unknown_method", "There is no method " + request.Service + "/" + request.Method + ". Load the methods again and choose one."}
}

// converse sends the messages and collects what comes back, until the server is done or a limit is reached.
func (r *runner) converse(ctx context.Context, conn *connection, method protoreflect.MethodDescriptor, messages []proto.Message, answer *response) ([]proto.Message, grpc.ClientStream, error) {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	description := &grpc.StreamDesc{ClientStreams: method.IsStreamingClient(), ServerStreams: method.IsStreamingServer()}
	stream, err := conn.NewStream(ctx, description, "/"+string(method.Parent().FullName())+"/"+string(method.Name()))
	if err != nil {
		return nil, nil, err
	}
	// At the same time as receiving, because a server may answer before it has read everything.
	go func() {
		for _, m := range messages {
			// The reason for a failure arrives with the next message received.
			if stream.SendMsg(m) != nil {
				return
			}
		}
		stream.CloseSend()
	}()

	var received []proto.Message
	for {
		message := dynamicpb.NewMessage(method.Output())
		if err := stream.RecvMsg(message); errors.Is(err, io.EOF) {
			return received, stream, nil
		} else if err != nil {
			return received, stream, err
		}
		size := proto.Size(message)
		if answer.SizeBytes+size > r.maxBytes {
			answer.Truncated = true
			return received, stream, status.Error(codes.Canceled, "")
		}
		answer.SizeBytes += size
		received = append(received, message)
		if !method.IsStreamingServer() {
			return received, stream, nil
		}
	}
}

func readMessages(text string, method protoreflect.MethodDescriptor, types resolver) ([]proto.Message, error) {
	parts := []json.RawMessage{json.RawMessage(cmp.Or(strings.TrimSpace(text), "{}"))}
	if method.IsStreamingClient() && parts[0][0] == '[' {
		var list []json.RawMessage
		if err := json.Unmarshal(parts[0], &list); err != nil {
			return nil, &failure{"invalid_message", "The messages are not a valid JSON list: " + err.Error()}
		}
		parts = list
	}
	messages := make([]proto.Message, 0, len(parts))
	for _, part := range parts {
		message := dynamicpb.NewMessage(method.Input())
		if err := (protojson.UnmarshalOptions{Resolver: types}).Unmarshal(part, message); err != nil {
			return nil, &failure{"invalid_message", "The message does not fit " + string(method.Input().FullName()) + ": " + plain(err)}
		}
		messages = append(messages, message)
	}
	return messages, nil
}

func bodyOf(received []proto.Message, isStream bool, result *status.Status, types resolver) (responseBody, error) {
	body := responseBody{Encoding: "utf8"}
	options := protojson.MarshalOptions{Resolver: types, EmitDefaultValues: true}
	encode := func(m proto.Message) ([]byte, error) {
		text, err := options.Marshal(m)
		if err != nil {
			return nil, err
		}
		var compact bytes.Buffer
		err = json.Compact(&compact, text)
		return compact.Bytes(), err
	}

	if len(received) == 0 && len(result.Proto().GetDetails()) > 0 {
		var details []string
		for _, d := range result.Proto().GetDetails() {
			text, err := encode(d)
			if err != nil {
				// A type that nobody described to us.
				text, _ = json.Marshal(map[string]string{"@type": d.TypeUrl})
			}
			details = append(details, string(text))
		}
		body.Data = `{"details":[` + strings.Join(details, ",") + "]}"
		return body, nil
	}

	texts := make([]string, 0, len(received))
	for _, m := range received {
		text, err := encode(m)
		if err != nil {
			return body, &failure{"invalid_response", "The response cannot be shown as JSON: " + plain(err)}
		}
		texts = append(texts, string(text))
	}
	body.Data = strings.Join(texts, ",")
	if isStream {
		body.Data = "[" + body.Data + "]"
	}
	return body, nil
}

// plain cleans up messages of the protobuf library, which varies its spaces on purpose.
func plain(err error) string {
	text := strings.Join(strings.FieldsFunc(err.Error(), unicode.IsSpace), " ")
	return strings.TrimPrefix(text, "proto: ")
}

// statusName is the name used in the gRPC documentation, such as NOT_FOUND.
func statusName(c codes.Code) string {
	if name, ok := code.Code_name[int32(c)]; ok {
		return name
	}
	return fmt.Sprintf("CODE_%d", c)
}

// resolver finds types in the files of the service first, and then common ones such as error details.
type resolver struct{ own *dynamicpb.Types }

func (r resolver) FindMessageByName(name protoreflect.FullName) (protoreflect.MessageType, error) {
	if found, err := r.own.FindMessageByName(name); err == nil {
		return found, nil
	}
	return protoregistry.GlobalTypes.FindMessageByName(name)
}

func (r resolver) FindMessageByURL(url string) (protoreflect.MessageType, error) {
	if found, err := r.own.FindMessageByURL(url); err == nil {
		return found, nil
	}
	return protoregistry.GlobalTypes.FindMessageByURL(url)
}

func (r resolver) FindExtensionByName(name protoreflect.FullName) (protoreflect.ExtensionType, error) {
	return r.own.FindExtensionByName(name)
}

func (r resolver) FindExtensionByNumber(message protoreflect.FullName, field protoreflect.FieldNumber) (protoreflect.ExtensionType, error) {
	return r.own.FindExtensionByNumber(message, field)
}

func sortedKeys[V any](m map[string]V) []string { return slices.Sorted(maps.Keys(m)) }
