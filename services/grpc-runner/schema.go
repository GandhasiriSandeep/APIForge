package main

import (
	"context"
	"path"
	"regexp"
	"slices"
	"strings"

	"github.com/bufbuild/protocompile"
	"github.com/jhump/protoreflect/grpcreflect"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"
)

type protoFile struct {
	Name    string `json:"name"`
	Content string `json:"content"`
}

var importLine = regexp.MustCompile(`(?m)\bimport\s+(?:public\s+|weak\s+)?"([^"]+)"`)

// compile reads .proto files and returns the services in them.
func compile(ctx context.Context, files []protoFile) ([]protoreflect.ServiceDescriptor, error) {
	sources := withImportPaths(files)
	compiler := protocompile.Compiler{Resolver: protocompile.WithStandardImports(&protocompile.SourceResolver{Accessor: protocompile.SourceAccessorFromMap(sources)})}
	compiled, err := compiler.Compile(ctx, sortedKeys(sources)...)
	if err != nil {
		return nil, &failure{"invalid_proto", "The .proto files cannot be used: " + err.Error()}
	}
	var services []protoreflect.ServiceDescriptor
	for _, file := range compiled {
		for i := range file.Services().Len() {
			services = append(services, file.Services().Get(i))
		}
	}
	return services, nil
}

// withImportPaths gives each file the path under which others import it. A
// browser only tells us the last part of the path.
func withImportPaths(files []protoFile) map[string]string {
	sources := map[string]string{}
	for _, f := range files {
		sources[f.Name] = f.Content
	}
	for _, f := range files {
		for _, found := range importLine.FindAllStringSubmatch(f.Content, -1) {
			imported, base := found[1], path.Base(found[1])
			content, isBase := sources[base]
			if _, exists := sources[imported]; !exists && isBase && !strings.HasPrefix(imported, "google/protobuf/") {
				delete(sources, base)
				sources[imported] = content
			}
		}
	}
	return sources
}

// reflectServices asks the server itself. With a name it only returns that service.
func reflectServices(ctx context.Context, conn *connection, name string) ([]protoreflect.ServiceDescriptor, error) {
	client := grpcreflect.NewClientAuto(ctx, conn)
	defer client.Reset()
	client.AllowMissingFileDescriptors()

	names := []string{name}
	if name == "" {
		var err error
		if names, err = client.ListServices(); err != nil {
			return nil, reflectionFailure(conn, err)
		}
		slices.Sort(names)
	}
	var services []protoreflect.ServiceDescriptor
	for _, n := range names {
		if strings.HasPrefix(n, "grpc.reflection.") {
			continue
		}
		service, err := client.ResolveService(n)
		if grpcreflect.IsElementNotFoundError(err) {
			// Listed but not described, or not there at all.
			continue
		} else if err != nil {
			return nil, reflectionFailure(conn, err)
		}
		services = append(services, service.UnwrapService())
	}
	return services, nil
}

func reflectionFailure(conn *connection, err error) error {
	if f := conn.explain(err); f != nil {
		return f
	}
	switch s := status.Convert(err); s.Code() {
	case codes.Unimplemented:
		return &failure{"no_reflection", "This server does not list its methods. Choose its .proto files instead."}
	case codes.DeadlineExceeded:
		return &failure{"timeout", "The server did not list its methods in time"}
	case codes.Canceled:
		return &failure{"cancelled", "The request was cancelled"}
	default:
		return &failure{"reflection_failed", "The server did not list its methods: " + statusName(s.Code()) + " " + s.Message()}
	}
}

// filesOf collects the file of a service and everything it imports.
func filesOf(service protoreflect.ServiceDescriptor) *protoregistry.Files {
	files := &protoregistry.Files{}
	var add func(file protoreflect.FileDescriptor)
	add = func(file protoreflect.FileDescriptor) {
		if _, err := files.FindFileByPath(file.Path()); err == nil || file.IsPlaceholder() {
			return
		}
		if files.RegisterFile(file) != nil {
			return
		}
		for i := range file.Imports().Len() {
			add(file.Imports().Get(i).FileDescriptor)
		}
	}
	add(service.ParentFile())
	return files
}
