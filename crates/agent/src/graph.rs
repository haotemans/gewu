//! Validate the whole graph before dispatch. Only the host defines executable nodes.
use gewu_storage::Result;
use std::collections::{BTreeMap, BTreeSet};

pub struct TaskNode<'a> {
    pub id: &'a str,
    pub after: &'a [&'a str],
    pub priority: i16,
}

/// Barrier batches, deterministic for equal priority. The depth limit counts
/// dependency hops (root = 1), not extra batches caused by the concurrency cap.
pub fn schedule<'a>(
    nodes: &[TaskNode<'a>],
    parallel: usize,
    max_depth: usize,
) -> Result<Vec<Vec<&'a str>>> {
    if nodes.is_empty() || nodes.len() > 64 || parallel == 0 {
        return Err("invalid graph size or concurrency".into());
    }
    let mut pending = BTreeMap::new();
    for node in nodes {
        if node.id.trim().is_empty()
            || node.id.len() > 64
            || pending.insert(node.id, node).is_some()
        {
            return Err("invalid or duplicate task".into());
        }
    }
    for node in nodes {
        let mut seen = BTreeSet::new();
        for id in node.after {
            if !pending.contains_key(id) || !seen.insert(id) {
                return Err("missing or duplicate dependency".into());
            }
        }
    }
    let mut depths = BTreeMap::new();
    let mut batches = Vec::new();
    while !pending.is_empty() {
        let mut ready: Vec<_> = pending
            .values()
            .copied()
            .filter(|node| node.after.iter().all(|id| depths.contains_key(id)))
            .collect();
        if ready.is_empty() {
            return Err("cyclic agent graph".into());
        }
        ready.sort_by_key(|node| std::cmp::Reverse(node.priority));
        let mut batch = Vec::new();
        for node in ready.into_iter().take(parallel) {
            let depth = node.after.iter().map(|id| depths[id]).max().unwrap_or(0) + 1;
            if depth > max_depth {
                return Err("agent dependency depth exceeded".into());
            }
            depths.insert(node.id, depth);
            batch.push(node.id);
            pending.remove(node.id);
        }
        batches.push(batch);
    }
    Ok(batches)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_before_scheduling_and_orders_ready_nodes() -> Result<()> {
        let node = |id, after, priority| TaskNode {
            id,
            after,
            priority,
        };
        let graph = [
            node("summary", &["a", "b"], 3),
            node("a", &["plan"], 1),
            node("b", &["plan"], 2),
            node("plan", &[], 0),
        ];
        assert_eq!(
            schedule(&graph, 2, 3)?,
            [vec!["plan"], vec!["b", "a"], vec!["summary"]]
        );
        assert_eq!(schedule(&graph, 1, 3)?.len(), 4);
        assert!(schedule(&graph, 0, 3).is_err());
        assert!(schedule(&graph, 2, 2).is_err());
        assert!(schedule(&graph[..3], 2, 3).is_err());
        assert!(schedule(&[node("a", &[], 0), node("a", &[], 0)], 2, 3).is_err());
        assert!(schedule(&[node("x", &[], 0), node("y", &["x", "x"], 0)], 2, 3).is_err());
        assert!(
            schedule(
                &[
                    node("x", &[], 0),
                    node("a", &["b"], 1),
                    node("b", &["a"], 0)
                ],
                2,
                3
            )
            .is_err()
        );
        Ok(())
    }
}
