use aiken/collection/dict
use aiken/collection/list
use aiken/interval.{Finite, Interval}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use contracts_library/authorization
use treasury/distribution
use treasury/types.{
  Accredit, Accredited, Action, Close, Closed, Contribution, Founder, Open,
  State, Terms,
}

pub fn authorized(key: ByteArray, tx: Transaction) -> Bool {
  authorization.is_authorized(
    VerificationKey(key),
    tx.extra_signatories,
    tx.withdrawals,
  )
}

pub fn all_founders(terms: Terms, tx: Transaction) -> Bool {
  list.all(terms.founders, fn(f) { authorized(f.key_hash, tx) })
}

pub fn valid_terms(t: Terms) -> Bool {
  and {
    t.version == 1,
    bytearray.length(t.period) > 0,
    bytearray.length(t.period) <= 64,
    bytearray.length(t.accreditor) == 28,
    t.minimum_output > 0,
    t.reserve >= t.minimum_output,
    t.treasury >= t.reserve,
    t.start_slot >= 0,
    t.end_slot > t.start_slot,
    !list.is_empty(t.founders),
    list.all(
      t.founders,
      fn(f) {
        and {
          bytearray.length(f.key_hash) == 28,
          f.address.payment_credential == VerificationKey(f.key_hash),
        }
      },
    ),
    list.sort(
      t.founders,
      fn(a, b) { bytearray.compare(a.key_hash, b.key_hash) },
    ) == t.founders,
    list.length(list.unique(list.map(t.founders, fn(f) { f.key_hash }))) == list.length(
      t.founders,
    ),
    list.length(list.unique(list.map(t.founders, fn(f) { f.address }))) == list.length(
      t.founders,
    ),
  }
}

pub fn valid_counts(t: Terms, counts: List<Contribution>) -> Bool {
  and {
    list.length(t.founders) == list.length(counts),
    list.all(
      list.zip(t.founders, counts),
      fn(pair) {
        let (founder, contribution) = pair
        founder.key_hash == contribution.key_hash && contribution.count >= 0
      },
    ),
  }
}

pub fn finite_range(range: Interval) -> (Int, Int) {
  expect Finite(low) = range.lower_bound.bound_type
  expect Finite(high) = range.upper_bound.bound_type
  expect low < high
  (low, high)
}

pub fn starts(t: Terms) -> Int {
  t.slot_time_zero + t.start_slot * 1000
}

pub fn ends(t: Terms) -> Int {
  t.slot_time_zero + t.end_slot * 1000
}

pub fn opening_range(t: Terms, range: Interval) -> Bool {
  let (_, high) = finite_range(range)
  high < starts(t) || high == starts(t) && !range.upper_bound.is_inclusive
}

pub fn accreditation_range(t: Terms, range: Interval) -> Bool {
  let (low, high) = finite_range(range)
  low >= starts(t) && (
    high < ends(t) || high == ends(t) && !range.upper_bound.is_inclusive
  )
}

pub fn closing_range(t: Terms, range: Interval) -> Bool {
  let (low, _) = finite_range(range)
  low >= ends(t)
}

pub fn state_value(
  policy: ByteArray,
  name: ByteArray,
  lovelace: Int,
) -> assets.Assets {
  assets.from_lovelace(lovelace) |> assets.add(policy, name, 1)
}

pub fn read_state(output: Output) -> State {
  expect InlineDatum(raw) = output.datum
  expect state: State = raw
  state
}

pub fn state_outputs(tx: Transaction, policy: ByteArray) -> List<Output> {
  list.filter(
    tx.outputs,
    fn(o) { o.address.payment_credential == Script(policy) },
  )
}

pub fn state_inputs(tx: Transaction, policy: ByteArray) -> List<Input> {
  list.filter(
    tx.inputs,
    fn(i) { i.output.address.payment_credential == Script(policy) },
  )
}

pub fn initial_state(t: Terms) -> State {
  State {
    terms: t,
    phase: Open,
    counts: list.map(
      t.founders,
      fn(f) { Contribution { key_hash: f.key_hash, count: 0 } },
    ),
    evidence: #"",
  }
}

pub fn mint(
  seed: OutputReference,
  name: ByteArray,
  t: Terms,
  policy: ByteArray,
  tx: Transaction,
) -> Bool {
  expect valid_terms(t)
  expect bytearray.length(name) > 0 && bytearray.length(name) <= 32
  expect [Pair(minted_name, amount)] = assets.tokens(tx.mint, policy)
    |> dict.to_pairs()
  expect [output] = state_outputs(tx, policy)
  and {
    minted_name == name,
    amount == 1,
    list.any(tx.inputs, fn(i) { i.output_reference == seed }),
    list.is_empty(state_inputs(tx, policy)),
    all_founders(t, tx),
    opening_range(t, tx.validity_range),
    output.address == Address {
      payment_credential: Script(policy),
      stake_credential: None,
    },
    output.value == state_value(policy, name, t.treasury),
    output.reference_script == None,
    read_state(output) == initial_state(t),
    list.all(
      tx.outputs,
      fn(o) { o == output || assets.quantity_of(o.value, policy, name) == 0 },
    ),
  }
}

pub fn pay_founder(
  f: Founder,
  amount: Int,
  outputs: List<Output>,
  minimum: Int,
) -> Bool {
  let matches = list.filter(outputs, fn(o) { o.address == f.address })
  if amount == 0 {
    list.is_empty(matches)
  } else {
    expect [output] = matches
    and {
      amount >= minimum,
      output.value == assets.from_lovelace(amount),
      output.datum == NoDatum,
      output.reference_script == None,
    }
  }
}

pub fn spend(
  seed: OutputReference,
  name: ByteArray,
  terms: Terms,
  datum: State,
  action: Action,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect valid_terms(terms)
  expect datum.terms == terms
  expect valid_counts(terms, datum.counts)
  expect Some(own_input) = list.find(
    tx.inputs,
    fn(i) { i.output_reference == own_ref },
  )
  expect Script(policy) = own_input.output.address.payment_credential
  expect [only_input] = state_inputs(tx, policy)
  expect only_input.output_reference == own_ref
  expect [output] = state_outputs(tx, policy)
  expect
    own_input.output.address == Address {
      payment_credential: Script(policy),
      stake_credential: None,
    }
  expect own_input.output.reference_script == None
  expect read_state(own_input.output) == datum
  expect own_input.output.value == state_value(policy, name, terms.treasury)
  expect output.address == own_input.output.address
  expect output.reference_script == None
  expect dict.is_empty(assets.tokens(tx.mint, policy))
  expect
    list.all(
      tx.outputs,
      fn(o) { o == output || assets.quantity_of(o.value, policy, name) == 0 },
    )
  // A seed is never spendable again. Reusing it is explicitly ruled out in fixtures too.
  expect !list.any(tx.inputs, fn(i) { i.output_reference == seed })
  let next = read_state(output)
  when action is {
    Accredit { counts, evidence } -> {
      expect datum.phase == Open
      expect datum == initial_state(terms)
      and {
        authorized(terms.accreditor, tx),
        accreditation_range(terms, tx.validity_range),
        valid_counts(terms, counts),
        bytearray.length(evidence) == 32,
        next == State { ..datum, phase: Accredited, counts, evidence },
        output.value == own_input.output.value,
      }
    }
    Close -> {
      expect datum.phase == Accredited
      expect bytearray.length(datum.evidence) == 32
      let keys = list.map(terms.founders, fn(f) { f.key_hash })
      let counts = list.map(datum.counts, fn(c) { c.count })
      let amounts = distribution.payouts(
        keys,
        counts,
        terms.treasury - terms.reserve,
        terms.mode,
      )
      and {
        all_founders(terms, tx),
        closing_range(terms, tx.validity_range),
        next == State { ..datum, phase: Closed },
        output.value == state_value(policy, name, terms.reserve),
        list.all(
          list.zip(terms.founders, amounts),
          fn(pair) {
            let (founder, amount) = pair
            pay_founder(founder, amount, tx.outputs, terms.minimum_output)
          },
        ),
      }
    }
  }
}
