package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/signal"
	"sync"
	"syscall"

	"github.com/peretyn/peretyn/services/runtime/server"
)

type line struct {
	StoreID    string `json:"storeId"`
	Operation  string `json:"operation"`
	Verdicts   int    `json:"verdicts"`
	StatusCode int    `json:"statusCode"`
	DurationNs int64  `json:"durationNs"`
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	if err := server.Run(ctx, server.Options{Version: "example", Observe: printCalls()}); err != nil {
		fmt.Fprintf(os.Stderr, "observer example: %v\n", err)
		os.Exit(1)
	}
}

func printCalls() func(server.Call) {
	var mu sync.Mutex
	encoder := json.NewEncoder(os.Stdout)
	return func(call server.Call) {
		mu.Lock()
		defer mu.Unlock()
		_ = encoder.Encode(line{
			StoreID:    call.StoreID,
			Operation:  call.Operation,
			Verdicts:   call.Verdicts,
			StatusCode: call.StatusCode,
			DurationNs: call.Duration.Nanoseconds(),
		})
	}
}
