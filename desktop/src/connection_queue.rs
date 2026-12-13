//! Serialize room changes without holding a lock during I/O or webview calls.
//! Only the latest request may update the window. Switch Room cancels queued
//! actions, including a restart that belonged to the previous room.
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Attempt {
    generation: u64,
    pub restart: bool,
}

#[derive(Default)]
struct State {
    generation: u64,
    running: Option<Attempt>,
    pending: Option<Attempt>,
}

#[derive(Default)]
pub struct ConnectionQueue(Mutex<State>);

#[derive(Debug, PartialEq, Eq)]
pub enum Finish {
    Publish,
    Discard,
    Start(Attempt),
}

impl ConnectionQueue {
    pub fn request(&self, restart: bool) -> Option<Attempt> {
        let mut state = self.0.lock().expect("room connection queue");
        state.generation += 1;
        let attempt = Attempt {
            generation: state.generation,
            restart: restart || state.pending.is_some_and(|p| p.restart),
        };
        if state.running.is_some() {
            state.pending = Some(attempt);
            return None;
        }
        state.running = Some(attempt);
        Some(attempt)
    }

    pub fn cancel(&self) {
        let mut state = self.0.lock().expect("room connection queue");
        state.generation += 1;
        state.pending = None;
    }

    pub fn current(&self, attempt: Attempt) -> bool {
        let state = self.0.lock().expect("room connection queue");
        state.running == Some(attempt) && state.generation == attempt.generation
    }

    pub fn finish(&self, attempt: Attempt) -> Finish {
        let mut state = self.0.lock().expect("room connection queue");
        if state.running != Some(attempt) {
            return Finish::Discard;
        }
        state.running = state.pending.take();
        if let Some(next) = state.running {
            Finish::Start(next)
        } else if state.generation == attempt.generation {
            Finish::Publish
        } else {
            Finish::Discard
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_retries_coalesce_and_only_the_newest_result_can_navigate() {
        let q = ConnectionQueue::default();
        let first = q.request(false).unwrap();
        assert!(q.current(first));
        assert_eq!(q.request(false), None);
        assert_eq!(q.request(false), None);
        assert!(!q.current(first));
        let Finish::Start(last) = q.finish(first) else {
            panic!("retry was lost");
        };
        assert!(!last.restart);
        assert!(q.current(last));
        assert_eq!(q.finish(first), Finish::Discard);
        assert!(q.current(last));
        assert_eq!(q.finish(last), Finish::Publish);
        assert!(!q.current(last));
    }

    #[test]
    fn switch_room_keeps_the_editor_open_despite_a_late_result() {
        let q = ConnectionQueue::default();
        let first = q.request(false).unwrap();
        assert_eq!(q.request(true), None);
        q.cancel();
        assert!(!q.current(first));
        assert_eq!(q.finish(first), Finish::Discard);
        assert!(!q.request(false).unwrap().restart);
    }

    #[test]
    fn a_new_room_does_not_inherit_the_previous_rooms_restart() {
        let q = ConnectionQueue::default();
        let old = q.request(false).unwrap();
        q.request(true);
        q.cancel();
        assert_eq!(q.request(false), None);
        let Finish::Start(next) = q.finish(old) else {
            panic!("new room should start after the previous worker returns");
        };
        assert!(!next.restart);
        assert_eq!(q.finish(next), Finish::Publish);
    }

    #[test]
    fn an_explicit_restart_survives_retries_for_the_same_room() {
        let q = ConnectionQueue::default();
        let first = q.request(false).unwrap();
        q.request(true);
        q.request(false);
        let Finish::Start(next) = q.finish(first) else {
            panic!("queued restart should run");
        };
        assert!(next.restart);
        assert_eq!(q.finish(next), Finish::Publish);
    }
}
