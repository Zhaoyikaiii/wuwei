package index

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
)

type BoardMoveRequest struct {
	Field          string               `json:"field"`
	Moves          []BoardMove          `json:"moves"`
	Review         bool                 `json:"review,omitempty"`
	ReviewSessions []BoardReviewSession `json:"review_sessions,omitempty"`
}

type BoardReviewSession struct {
	ID      string `json:"agent_id"`
	Machine string `json:"machine"`
	Created uint64 `json:"created_ms"`
	Turn    uint64 `json:"turn"`
}

type BoardMove struct {
	Path         string `json:"path"`
	Entity       string `json:"entity"`
	From         string `json:"from"`
	To           string `json:"to"`
	ExpectedHash string `json:"expected_hash"`
}

// MoveBoardCards prepares all edits from the same snapshot. BatchEdit verifies
// the on-disk versions again and stages the changes together.
func (s *Store) MoveBoardCards(ctx context.Context, root string, req BoardMoveRequest) (BatchEditResult, error) {
	return s.MoveBoardCardsChecked(ctx, root, req, nil)
}

// Recheck the reviewed sessions after acquiring the writer and validating
// the drafts. An unguarded caller cannot accidentally accept a review.
func (s *Store) MoveBoardCardsChecked(ctx context.Context, root string, req BoardMoveRequest, beforePublish func() error) (BatchEditResult, error) {
	if req.Review != (beforePublish != nil) || req.Review != (len(req.ReviewSessions) > 0) {
		return BatchEditResult{}, ErrInvalidEdit
	}
	field := normalizeKey(req.Field)
	if field == "kind" || !fieldName.MatchString(field) || len(req.Moves) == 0 {
		return BatchEditResult{}, fmt.Errorf("%w: expected a board field and at least one move", ErrInvalidEdit)
	}
	g, err := s.ensureFresh(ctx)
	if err != nil {
		return BatchEditResult{}, err
	}
	batch, err := withVault(root, func(_ *os.Root, rules *Schema) (BatchEditRequest, error) {
		var batch BatchEditRequest
		seen := make(map[string]bool, len(req.Moves))
		for _, m := range req.Moves {
			if err := ctx.Err(); err != nil {
				return BatchEditRequest{}, err
			}
			if err := validateNotePath(m.Path); err != nil {
				return BatchEditRequest{}, err
			}
			if seen[m.Path] {
				return BatchEditRequest{}, fmt.Errorf("%w: duplicate card %q", ErrInvalidEdit, m.Path)
			}
			seen[m.Path] = true
			hash, err := validateNoteHash(m.ExpectedHash)
			if err != nil {
				return BatchEditRequest{}, err
			}
			id, ok := g.pathToID[m.Path]
			if !ok {
				return BatchEditRequest{}, sql.ErrNoRows
			}
			d := &g.docs[id]
			if d.contentHash != hash {
				return BatchEditRequest{}, &HashConflict{Path: m.Path, ContentHash: d.contentHash}
			}
			// The draft replaces the entire note. Never derive it from a
			// truncated or normalized projection of the original file.
			if digest([]byte(d.content)) != hash {
				return BatchEditRequest{}, fmt.Errorf("%w: incomplete indexed content for %q", ErrInvalidEdit, m.Path)
			}
			if d.Entity != m.Entity || d.properties[field] != m.From {
				return BatchEditRequest{}, fmt.Errorf("%w: card %q does not match the board", ErrInvalidEdit, m.Path)
			}
			content, err := rules.boardEnumEdit(m.Path, d.content, m.Entity, field, m.From, m.To)
			if err != nil {
				return BatchEditRequest{}, fmt.Errorf("%s: %w", m.Path, err)
			}
			batch.Operations = append(batch.Operations, BatchEditOp{Action: "edit", Path: m.Path, ExpectedHash: hash, Content: &content})
		}
		return batch, nil
	})
	if err != nil {
		return BatchEditResult{}, err
	}
	res, err := s.batchEdit(ctx, root, batch, beforePublish)
	return res, boardMoveError(err)
}

// Redact note bodies without losing any joined rollback and recovery errors.
func boardMoveError(err error) error {
	if joined, ok := err.(interface{ Unwrap() []error }); ok {
		var parts []error
		for _, part := range joined.Unwrap() {
			parts = append(parts, boardMoveError(part))
		}
		return errors.Join(parts...)
	}
	if conflict, ok := err.(*EditConflict); ok {
		return &HashConflict{Path: conflict.Path, ContentHash: conflict.ContentHash}
	}
	return err
}
