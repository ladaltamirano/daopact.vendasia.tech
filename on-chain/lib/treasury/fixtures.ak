use aiken/collection/list
use aiken/interval
use cardano/address
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use treasury/distribution
use treasury/rules
use treasury/types.{
  Accredited, Closed, Contribution, Founder, Mixed, Paid, State, Terms,
}

pub const key_a = #"00000000000000000000000000000000000000000000000000000001"

pub const key_b = #"00000000000000000000000000000000000000000000000000000002"

pub const key_c = #"00000000000000000000000000000000000000000000000000000003"

pub const key_d = #"00000000000000000000000000000000000000000000000000000004"

pub const accreditor =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const policy = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const token = "DAOPact"

pub const evidence =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

pub fn reference(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    output_index: index,
  }
}

pub fn terms(n: Int) -> Terms {
  let keys = list.take([key_a, key_b, key_c, key_d], n)
  Terms {
    version: 1,
    period: "period-1",
    founders: list.map(
      keys,
      fn(k) {
        Founder { key_hash: k, address: address.from_verification_key(k) }
      },
    ),
    accreditor,
    treasury: 1000000000,
    reserve: if n == 3 {
      100000000
    } else {
      200000000
    },
    minimum_output: 1000000,
    start_slot: 100,
    end_slot: 200,
    slot_time_zero: 0,
    criterion: Paid,
    mode: Mixed,
  }
}

pub fn box(_t: Terms, phase_state: State, amount: Int) -> Output {
  Output {
    address: address.from_script(policy),
    value: rules.state_value(policy, token, amount),
    datum: InlineDatum(phase_state),
    reference_script: None,
  }
}

pub fn counted(t: Terms) -> State {
  let counts = if list.length(t.founders) == 4 {
    [4, 3, 2, 1]
  } else if list.length(t.founders) == 3 {
    [3, 2, 1]
  } else if list.length(t.founders) == 2 {
    [3, 1]
  } else {
    [1]
  }
  State {
    terms: t,
    phase: Accredited,
    counts: list.map2(
      t.founders,
      counts,
      fn(f, count) { Contribution { key_hash: f.key_hash, count } },
    ),
    evidence,
  }
}

pub fn fee_input(t: Terms) -> Input {
  Input {
    output_reference: reference(2),
    output: Output {
      address: address.from_verification_key(accreditor),
      value: assets.from_lovelace(1000000 + t.treasury),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

pub fn mint_tx(t: Terms) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [Input { ..fee_input(t), output_reference: reference(0) }],
    outputs: [box(t, rules.initial_state(t), t.treasury)],
    mint: assets.from_asset(policy, token, 1),
    extra_signatories: list.map(t.founders, fn(f) { f.key_hash }),
    validity_range: interval.between(0, 99999),
  }
}

pub fn accredit_tx(t: Terms) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: reference(1),
        output: box(t, rules.initial_state(t), t.treasury),
      },
      fee_input(t),
    ],
    outputs: [box(t, counted(t), t.treasury)],
    extra_signatories: [t.accreditor],
    validity_range: interval.between(100000, 199999),
  }
}

pub fn close_tx(t: Terms, state: State) -> Transaction {
  let amounts = distribution.payouts(
    list.map(t.founders, fn(f) { f.key_hash }),
    list.map(state.counts, fn(c) { c.count }),
    t.treasury - t.reserve,
    t.mode,
  )
  let payments = list.map(
    list.filter(
      list.zip(t.founders, amounts),
      fn(pair) {
        let (_, amount) = pair
        amount > 0
      },
    ),
    fn(pair) {
      let (f, amount) = pair
      Output {
        address: f.address,
        value: assets.from_lovelace(amount),
        datum: NoDatum,
        reference_script: None,
      }
    },
  )
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: reference(1),
        output: box(t, state, t.treasury),
      },
      fee_input(t),
    ],
    outputs: [box(t, State { ..state, phase: Closed }, t.reserve), ..payments],
    extra_signatories: list.map(t.founders, fn(f) { f.key_hash }),
    validity_range: interval.between(200000, 210000),
  }
}
