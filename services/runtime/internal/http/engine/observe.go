package engine

import (
	"context"
	"time"

	openfgav1 "github.com/openfga/api/proto/openfga/v1"
	"github.com/peretyn/peretyn/services/runtime/internal/http/respond"
)

type Call struct {
	StoreID    string
	Operation  string
	Verdicts   int
	StatusCode int
	Duration   time.Duration
}

type storeRequest interface {
	GetStoreId() string
}

func observed[Req storeRequest, Resp any](observe func(Call), operation string, call func(context.Context, Req) (Resp, error)) func(context.Context, Req) (Resp, error) {
	if observe == nil {
		return call
	}
	return func(ctx context.Context, req Req) (Resp, error) {
		start := time.Now()
		resp, err := call(ctx, req)
		observe(Call{
			StoreID:    req.GetStoreId(),
			Operation:  operation,
			Verdicts:   countVerdicts(resp),
			StatusCode: respond.EngineStatusCode(err),
			Duration:   time.Since(start),
		})
		return resp, err
	}
}

func countVerdicts(resp any) int {
	switch answer := resp.(type) {
	case *openfgav1.CheckResponse:
		if answer != nil {
			return 1
		}
	case *openfgav1.BatchCheckResponse:
		return countAnswered(answer.GetResult())
	}
	return 0
}

func countAnswered(results map[string]*openfgav1.BatchCheckSingleResult) int {
	answered := 0
	for _, result := range results {
		if result.GetError() == nil {
			answered++
		}
	}
	return answered
}
