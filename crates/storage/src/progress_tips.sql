-- Derived only. Replica merges carry progress_questions/progress_edges, never this table.
CREATE TABLE IF NOT EXISTS progress_tips(
    book TEXT NOT NULL, id TEXT NOT NULL, question TEXT NOT NULL, clock INTEGER NOT NULL,
    PRIMARY KEY(book,id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS progress_tips_by_question ON progress_tips(book,question,clock DESC,id);

CREATE TRIGGER IF NOT EXISTS progress_tips_question_insert AFTER INSERT ON progress_questions BEGIN
    INSERT INTO progress_tips
    SELECT new.book,new.id,new.question,new.clock
    WHERE NOT EXISTS(SELECT 1 FROM progress_edges WHERE book=new.book AND parent=new.id);
END;
CREATE TRIGGER IF NOT EXISTS progress_tips_question_delete AFTER DELETE ON progress_questions BEGIN
    DELETE FROM progress_tips WHERE book=old.book AND id=old.id;
END;
CREATE TRIGGER IF NOT EXISTS progress_tips_question_update AFTER UPDATE ON progress_questions BEGIN
    DELETE FROM progress_tips WHERE book=old.book AND id=old.id;
    INSERT INTO progress_tips
    SELECT new.book,new.id,new.question,new.clock
    WHERE NOT EXISTS(SELECT 1 FROM progress_edges WHERE book=new.book AND parent=new.id);
END;
CREATE TRIGGER IF NOT EXISTS progress_tips_edge_insert AFTER INSERT ON progress_edges BEGIN
    DELETE FROM progress_tips WHERE book=new.book AND id=new.parent;
END;
CREATE TRIGGER IF NOT EXISTS progress_tips_edge_delete AFTER DELETE ON progress_edges BEGIN
    INSERT INTO progress_tips
    SELECT q.book,q.id,q.question,q.clock FROM progress_questions q WHERE q.book=old.book AND q.id=old.parent
    AND NOT EXISTS(SELECT 1 FROM progress_edges WHERE book=old.book AND parent=old.parent);
END;
CREATE TRIGGER IF NOT EXISTS progress_tips_edge_update AFTER UPDATE OF book,parent ON progress_edges BEGIN
    DELETE FROM progress_tips WHERE book=new.book AND id=new.parent;
    INSERT INTO progress_tips
    SELECT q.book,q.id,q.question,q.clock FROM progress_questions q WHERE q.book=old.book AND q.id=old.parent
    AND NOT EXISTS(SELECT 1 FROM progress_edges WHERE book=old.book AND parent=old.parent);
END;
