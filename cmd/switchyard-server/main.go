// Command switchyard-server runs the Switchyard sandbox API: the protocol
// actors of internal/core under the production runtime, behind the HTTP API
// described by api/openapi.yaml. All money is fake.
//
// Usage:
//
//	switchyard-server [serve] [-dev]   run the API (default)
//	switchyard-server audit            verify every bank's journal hash chain
//
// Configuration comes only from environment variables (see .env.example).
// serve refuses to start without SWITCHYARD_KEY_PEPPER and
// SWITCHYARD_LINK_KEY unless -dev is given, in which case missing secrets
// are generated for the process and API keys stop working on restart.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// Exit codes.
const (
	exitOK    = 0
	exitError = 1
	exitUsage = 2
)

func main() {
	os.Exit(run(os.Args[1:], os.Getenv, os.Stdout, os.Stderr))
}

func run(args []string, getenv func(string) string, stdout, stderr io.Writer) int {
	if mutation.Enabled {
		_, _ = fmt.Fprintln(stderr, "switchyard-server: refusing to run a binary built with the mutation tag")
		return exitError
	}
	cmd := "serve"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd, args = args[0], args[1:]
	}
	var err error
	switch cmd {
	case "serve":
		err = serve(args, getenv, stderr)
	case "audit":
		err = audit(context.Background(), getenv, stdout)
	default:
		_, _ = fmt.Fprintf(stderr, "switchyard-server: unknown command %q (want serve or audit)\n", cmd)
		return exitUsage
	}
	if errors.Is(err, flag.ErrHelp) {
		return exitUsage
	}
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "switchyard-server:", err)
		return exitError
	}
	return exitOK
}

func serve(args []string, getenv func(string) string, stderr io.Writer) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dev := fs.Bool("dev", false, "generate missing secrets for this process (local development only)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	mode := requireSecrets
	if *dev {
		mode = generateSecrets
	}
	cfg, err := loadConfig(getenv, mode)
	if err != nil {
		return err
	}
	log := slog.New(slog.NewJSONHandler(stderr, nil))
	if cfg.Dev {
		log.Warn("dev mode: missing secrets were generated for this process; API keys stop working on restart")
	}
	sig, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return serveUntil(sig, cfg, log)
}

// serveUntil runs the server until ctx ends or the listener fails, then
// shuts down gracefully: stop accepting requests, let in-flight requests
// finish, stop the actors, and close storage.
func serveUntil(ctx context.Context, cfg config, log *slog.Logger) error {
	runCtx, cancelRun := context.WithCancel(context.Background())
	defer cancelRun()
	a, err := newApp(runCtx, cfg, coreRoles(), log)
	if err != nil {
		return err
	}
	defer a.close()
	a.start(runCtx)
	srv := httpServer(cfg.Addr, a.handler)
	listenErr := make(chan error, 1)
	go func() { listenErr <- srv.ListenAndServe() }()
	log.Info("listening", "addr", cfg.Addr, "database", cfg.DatabaseURL != "")
	select {
	case <-ctx.Done():
		err = nil
	case err = <-listenErr:
	}
	log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), api.Config{}.WriteTimeout())
	defer cancel()
	if serr := srv.Shutdown(shutdownCtx); serr != nil {
		log.Error("http shutdown", "err", serr)
	}
	cancelRun()
	a.wait()
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}
