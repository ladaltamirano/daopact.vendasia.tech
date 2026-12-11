use aiken/collection/list
use aiken/primitive/bytearray
use treasury/types.{Equal, Mode}

pub type Share {
  Share { key_hash: ByteArray, amount: Int, remainder: Int }
}

/// Largest remainders independently in each tranche, with byte-order ties.
/// Returned amounts retain the input order, not a sort-dependent row index.
pub fn allocate(
  keys: List<ByteArray>,
  weights: List<Int>,
  total: Int,
) -> List<Int> {
  expect total >= 0
  expect !list.is_empty(keys)
  expect list.length(keys) == list.length(weights)
  expect list.all(weights, fn(w) { w >= 0 })
  let sum = list.foldl(weights, 0, fn(w, acc) { w + acc })
  expect sum > 0
  let shares = list.map2(
    keys,
    weights,
    fn(key, w) {
      Share {
        key_hash: key,
        amount: total * w / sum,
        remainder: total * w % sum,
      }
    },
  )
  let remaining = total - list.foldl(shares, 0, fn(s, acc) { s.amount + acc })
  list.map(
    shares,
    fn(s) {
      let rank = list.length(
        list.filter(shares, fn(other) { other.remainder > s.remainder || and {
              other.remainder == s.remainder,
              bytearray.compare(other.key_hash, s.key_hash) == Less,
            } }),
      )
      s.amount + if rank < remaining {
        1
      } else {
        0
      }
    },
  )
}

pub fn payouts(
  keys: List<ByteArray>,
  counts: List<Int>,
  total: Int,
  mode: Mode,
) -> List<Int> {
  expect list.length(keys) == list.length(counts)
  expect list.all(counts, fn(n) { n >= 0 })
  let equal = list.map(keys, fn(_) { 1 })
  if mode == Equal || list.all(counts, fn(n) { n == 0 }) {
    allocate(keys, equal, total)
  } else {
    let base = allocate(keys, equal, total / 2)
    let variable = allocate(keys, counts, total - total / 2)
    list.map2(base, variable, fn(a, b) { a + b })
  }
}
