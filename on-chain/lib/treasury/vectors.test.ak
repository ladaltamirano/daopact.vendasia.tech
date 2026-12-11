use aiken/collection/list
use aiken/fuzz
use treasury/distribution
use treasury/types.{Equal, Mixed}

// Shared expected values: off-chain/test-vectors/treasury.json.

test shared_vector_equal_two() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
    ],
    [3, 1],
    800000000,
    Equal,
  ) == [400000000, 400000000]
}

test shared_vector_mixed_three_to_one() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
    ],
    [3, 1],
    800000000,
    Mixed,
  ) == [500000000, 300000000]
}

test shared_vector_mixed_three_to_three() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
    ],
    [3, 3],
    800000000,
    Mixed,
  ) == [400000000, 400000000]
}

test shared_vector_mixed_three_founders() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
      #"00000000000000000000000000000000000000000000000000000003",
    ],
    [3, 2, 1],
    900000000,
    Mixed,
  ) == [375000000, 300000000, 225000000]
}

test shared_vector_zero_contributions() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
      #"00000000000000000000000000000000000000000000000000000003",
    ],
    [0, 0, 0],
    10,
    Mixed,
  ) == [4, 3, 3]
}

test shared_vector_equal_remainder() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
      #"00000000000000000000000000000000000000000000000000000003",
    ],
    [3, 2, 1],
    10,
    Equal,
  ) == [4, 3, 3]
}

test shared_vector_permuted_remainder() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000003",
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
    ],
    [1, 1, 1],
    10,
    Equal,
  ) == [3, 4, 3]
}

test shared_vector_odd_tranches() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
      #"00000000000000000000000000000000000000000000000000000003",
    ],
    [1, 1, 1],
    11,
    Mixed,
  ) == [4, 4, 3]
}

test shared_vector_zero_quota() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
      #"00000000000000000000000000000000000000000000000000000003",
    ],
    [0, 0, 1],
    1,
    Mixed,
  ) == [0, 0, 1]
}

test shared_vector_zero_total() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
      #"00000000000000000000000000000000000000000000000000000003",
    ],
    [3, 2, 1],
    0,
    Mixed,
  ) == [0, 0, 0]
}

test shared_vector_one_founder() {
  distribution.payouts(
    [#"00000000000000000000000000000000000000000000000000000001"],
    [3],
    800000000,
    Mixed,
  ) == [800000000]
}

test shared_vector_beyond_float_precision() {
  distribution.payouts(
    [
      #"00000000000000000000000000000000000000000000000000000001",
      #"00000000000000000000000000000000000000000000000000000002",
    ],
    [1, 1],
    900719925474099300001,
    Mixed,
  ) == [450359962737049650001, 450359962737049650000]
}

// Independent conservation properties span arbitrary totals, not only demo fixtures.
test property_equal_conserves(total via fuzz.int_between(0, 1000000000000)) {
  let amounts = distribution.payouts(
    [#"01", #"02", #"03"],
    [0, 0, 0],
    total,
    Equal,
  )
  list.foldl(amounts, 0, fn(n, acc) { n + acc }) == total && list.all(
    amounts,
    fn(n) { n >= 0 },
  )
}

test property_mixed_conserves(total via fuzz.int_between(0, 1000000000000)) {
  let amounts = distribution.payouts(
    [#"03", #"01", #"02"],
    [0, 3, 1],
    total,
    Mixed,
  )
  list.foldl(amounts, 0, fn(n, acc) { n + acc }) == total && list.all(
    amounts,
    fn(n) { n >= 0 },
  )
}

test negative_count_is_rejected() fail {
  distribution.payouts([#"01", #"02"], [1, -1], 10, Mixed) == []
}

test mismatched_count_vector_is_rejected() fail {
  distribution.payouts([#"01", #"02"], [1], 10, Mixed) == []
}
