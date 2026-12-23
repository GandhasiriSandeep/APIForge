package main

import (
	"bytes"
	"encoding/json"
	"strings"

	"google.golang.org/protobuf/reflect/protoreflect"
)

// Wide or deeply nested messages are cut off here, so that a list of many methods stays small.
const (
	maxExampleDepth  = 5
	maxExampleFields = 200
)

// exampleOf writes a message with every field in it, for people to fill in.
func exampleOf(method protoreflect.MethodDescriptor) string {
	budget := maxExampleFields
	text := exampleMessage(method.Input(), 1, &budget)
	if method.IsStreamingClient() {
		text = "[" + text + "]"
	}
	var pretty bytes.Buffer
	if json.Indent(&pretty, []byte(text), "", "  ") != nil {
		return "{}"
	}
	return pretty.String()
}

// How well-known types look in JSON.
var wellKnown = map[protoreflect.FullName]string{
	"google.protobuf.Timestamp":   `"2026-01-01T00:00:00Z"`,
	"google.protobuf.Duration":    `"0s"`,
	"google.protobuf.FieldMask":   `""`,
	"google.protobuf.Struct":      `{}`,
	"google.protobuf.Value":       `null`,
	"google.protobuf.ListValue":   `[]`,
	"google.protobuf.Any":         `{}`,
	"google.protobuf.BoolValue":   `false`,
	"google.protobuf.StringValue": `""`,
	"google.protobuf.BytesValue":  `""`,
	"google.protobuf.Int32Value":  `0`,
	"google.protobuf.UInt32Value": `0`,
	"google.protobuf.Int64Value":  `"0"`,
	"google.protobuf.UInt64Value": `"0"`,
	"google.protobuf.FloatValue":  `0`,
	"google.protobuf.DoubleValue": `0`,
}

func exampleMessage(message protoreflect.MessageDescriptor, depth int, budget *int) string {
	if text, ok := wellKnown[message.FullName()]; ok {
		return text
	}
	if depth > maxExampleDepth {
		return "{}"
	}
	var fields []string
	for i := range message.Fields().Len() {
		field := message.Fields().Get(i)
		// Only one field of a oneof can be set.
		if oneof := field.ContainingOneof(); oneof != nil && oneof.Fields().Get(0) != field {
			continue
		}
		if *budget--; *budget < 0 {
			break
		}
		name, _ := json.Marshal(field.JSONName())
		fields = append(fields, string(name)+":"+exampleField(field, depth, budget))
	}
	return "{" + strings.Join(fields, ",") + "}"
}

func exampleField(field protoreflect.FieldDescriptor, depth int, budget *int) string {
	if field.IsMap() {
		return "{}"
	}
	value := exampleValue(field, depth, budget)
	if field.IsList() {
		return "[" + value + "]"
	}
	return value
}

func exampleValue(field protoreflect.FieldDescriptor, depth int, budget *int) string {
	switch field.Kind() {
	case protoreflect.MessageKind, protoreflect.GroupKind:
		return exampleMessage(field.Message(), depth+1, budget)
	case protoreflect.EnumKind:
		if field.Enum().FullName() == "google.protobuf.NullValue" {
			return "null"
		}
		return `"` + string(field.Enum().Values().Get(0).Name()) + `"`
	case protoreflect.BoolKind:
		return "false"
	case protoreflect.StringKind, protoreflect.BytesKind:
		return `""`
	case protoreflect.Int64Kind, protoreflect.Sint64Kind, protoreflect.Sfixed64Kind, protoreflect.Uint64Kind, protoreflect.Fixed64Kind:
		// JSON numbers are not exact enough, so these are text.
		return `"0"`
	default:
		return "0"
	}
}
