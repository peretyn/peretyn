package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/peretyn/peretyn/services/runtime/server"
)

var version = "dev"

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	if err := server.Run(ctx, server.Options{Version: version}); err != nil {
		fmt.Fprintf(os.Stderr, "peretyn-runtime: %v\n", err)
		os.Exit(1)
	}
}
