-- Standalone correction to the frozen unpublished operator_note candidate only.
-- Historical author/operator organization are immutable snapshots; user organization may change.
ALTER TABLE operator_note DROP CONSTRAINT operator_note_author_scope_fk;
ALTER TABLE operator_note ADD CONSTRAINT operator_note_author_fk FOREIGN KEY(author_id) REFERENCES user_accounts(id);
ALTER TABLE operator_note_operation DROP CONSTRAINT operator_note_operation_actor_scope_fk;
ALTER TABLE operator_note_operation ADD CONSTRAINT operator_note_operation_actor_fk FOREIGN KEY(actor_id) REFERENCES user_accounts(id);
