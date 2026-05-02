use std::collections::VecDeque;

pub const DEFAULT_CAP: usize = 1024 * 1024; // 1 MB

pub struct ScrollbackBuffer {
    buf: VecDeque<u8>,
    cap: usize,
}

impl ScrollbackBuffer {
    pub fn new(cap: usize) -> Self {
        Self { buf: VecDeque::with_capacity(cap.min(64 * 1024)), cap }
    }

    pub fn push(&mut self, chunk: &[u8]) {
        if self.cap == 0 {
            return;
        }
        if chunk.len() >= self.cap {
            self.buf.clear();
            let tail = &chunk[chunk.len() - self.cap..];
            self.buf.extend(tail.iter().copied());
            return;
        }
        let overflow = (self.buf.len() + chunk.len()).saturating_sub(self.cap);
        for _ in 0..overflow {
            self.buf.pop_front();
        }
        self.buf.extend(chunk.iter().copied());
    }

    pub fn snapshot(&self) -> Vec<u8> {
        self.buf.iter().copied().collect()
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.buf.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn push_under_cap_keeps_all_bytes() {
        let mut sb = ScrollbackBuffer::new(100);
        sb.push(b"hello");
        sb.push(b" world");
        assert_eq!(sb.snapshot(), b"hello world");
    }

    #[test]
    fn push_exactly_cap_keeps_all_bytes() {
        let mut sb = ScrollbackBuffer::new(11);
        sb.push(b"hello world");
        assert_eq!(sb.snapshot(), b"hello world");
    }

    #[test]
    fn push_over_cap_drops_front() {
        let mut sb = ScrollbackBuffer::new(5);
        sb.push(b"hello");
        sb.push(b" world");
        // Total 11 bytes pushed, cap 5 → keep last 5 = " world"[1..] = "world"
        assert_eq!(sb.snapshot(), b"world");
    }

    #[test]
    fn push_huge_single_chunk_keeps_tail() {
        let mut sb = ScrollbackBuffer::new(5);
        sb.push(b"abcdefghij");
        assert_eq!(sb.snapshot(), b"fghij");
    }

    #[test]
    fn snapshot_does_not_mutate() {
        let mut sb = ScrollbackBuffer::new(100);
        sb.push(b"hello");
        let _ = sb.snapshot();
        assert_eq!(sb.snapshot(), b"hello");
    }
}
