use aiken/collection/list
use aiken/interval
use cardano/address
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use treasury/fixtures as f
use treasury/rules
use treasury/types.{
  Accredit, Action, Close, Closed, Contribution, Equal, Founder, Signed, State,
  Terms,
}

/// One multi-purpose script per pact: its own hash is both state policy and payment credential.
/// This avoids a circular mint-policy/spending-address dependency.
validator treasury(
  seed: OutputReference,
  token_name: ByteArray,
  terms: Terms,
  founder_limit: Int,
) {
  mint(_redeemer: Data, policy: PolicyId, tx: Transaction) {
    expect founder_limit > 0 && list.length(terms.founders) <= founder_limit
    rules.mint(seed, token_name, terms, policy, tx)
  }

  spend(
    datum: Option<State>,
    action: Action,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect founder_limit > 0 && list.length(terms.founders) <= founder_limit
    expect Some(state) = datum
    rules.spend(seed, token_name, terms, state, action, own_ref, tx)
  }

  else(_) {
    fail
  }
}

fn minted(t: Terms, tx: Transaction) -> Bool {
  treasury.mint(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    0,
    f.policy,
    tx,
  )
}

fn accredited(t: Terms, tx: Transaction) -> Bool {
  let state = f.counted(t)
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(rules.initial_state(t)),
    Accredit { counts: state.counts, evidence: state.evidence },
    f.reference(1),
    tx,
  )
}

fn closed(t: Terms, state: State, tx: Transaction) -> Bool {
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(state),
    Close,
    f.reference(1),
    tx,
  )
}

fn cardano_output_with_stake(o: Output) -> Output {
  Output { ..o, address: address.with_delegation_key(o.address, f.key_a) }
}

test opens_with_all_1_founders() {
  let t = f.terms(1)
  minted(t, f.mint_tx(t))
}

test accredits_1_founders() {
  let t = f.terms(1)
  accredited(t, f.accredit_tx(t))
}

test closes_with_all_1_founders() {
  let t = f.terms(1)
  let state = f.counted(t)
  closed(t, state, f.close_tx(t, state))
}

test opens_with_all_2_founders() {
  let t = f.terms(2)
  minted(t, f.mint_tx(t))
}

test accredits_2_founders() {
  let t = f.terms(2)
  accredited(t, f.accredit_tx(t))
}

test closes_with_all_2_founders() {
  let t = f.terms(2)
  let state = f.counted(t)
  closed(t, state, f.close_tx(t, state))
}

test opens_with_all_3_founders() {
  let t = f.terms(3)
  minted(t, f.mint_tx(t))
}

test accredits_3_founders() {
  let t = f.terms(3)
  accredited(t, f.accredit_tx(t))
}

test closes_with_all_3_founders() {
  let t = f.terms(3)
  let state = f.counted(t)
  closed(t, state, f.close_tx(t, state))
}

test contracts_library_rejects_missing_founder_on_mint() fail {
  let t = f.terms(2)
  minted(t, Transaction { ..f.mint_tx(t), extra_signatories: [f.key_a] })
}

test mint_rejects_two_tokens() fail {
  let t = f.terms(2)
  minted(
    t,
    Transaction {
      ..f.mint_tx(t),
      mint: assets.from_asset(f.policy, f.token, 2),
    },
  )
}

test mint_rejects_second_asset_name() fail {
  let t = f.terms(2)
  minted(
    t,
    Transaction {
      ..f.mint_tx(t),
      mint: assets.from_asset(f.policy, f.token, 1)
        |> assets.add(f.policy, "other", 1),
    },
  )
}

test mint_rejects_burn() fail {
  let t = f.terms(2)
  minted(
    t,
    Transaction {
      ..f.mint_tx(t),
      mint: assets.from_asset(f.policy, f.token, -1),
    },
  )
}

test mint_rejects_missing_seed() fail {
  let t = f.terms(2)
  minted(t, Transaction { ..f.mint_tx(t), inputs: [f.fee_input(t)] })
}

test mint_rejects_late_activation() fail {
  let t = f.terms(2)
  minted(
    t,
    Transaction {
      ..f.mint_tx(t),
      validity_range: interval.between(100000, 110000),
    },
  )
}

test mint_rejects_infinite_validity() fail {
  let t = f.terms(2)
  minted(t, Transaction { ..f.mint_tx(t), validity_range: interval.after(0) })
}

test mint_rejects_duplicate_state_output() fail {
  let t = f.terms(2)
  let tx = f.mint_tx(t)
  minted(t, Transaction { ..tx, outputs: list.concat(tx.outputs, tx.outputs) })
}

test mint_rejects_wrong_initial_funds() fail {
  let t = f.terms(2)
  minted(
    t,
    Transaction {
      ..f.mint_tx(t),
      outputs: [f.box(t, rules.initial_state(t), t.treasury - 1)],
    },
  )
}

test mint_rejects_wrong_initial_phase() fail {
  let t = f.terms(2)
  minted(
    t,
    Transaction {
      ..f.mint_tx(t),
      outputs: [f.box(t, f.counted(t), t.treasury)],
    },
  )
}

test mint_rejects_staking_credential_on_state() fail {
  let t = f.terms(2)
  let o = f.box(t, rules.initial_state(t), t.treasury)
  minted(
    t,
    Transaction { ..f.mint_tx(t), outputs: [cardano_output_with_stake(o)] },
  )
}

test mint_rejects_empty_founders() fail {
  let t = Terms { ..f.terms(2), founders: [] }
  minted(t, f.mint_tx(t))
}

test mint_rejects_duplicate_keys() fail {
  let t = Terms {
    ..f.terms(2),
    founders: [
      Founder {
        key_hash: f.key_a,
        address: address.from_verification_key(f.key_a),
      },
      Founder {
        key_hash: f.key_a,
        address: address.from_verification_key(f.key_a),
      },
    ],
  }
  minted(t, f.mint_tx(t))
}

test mint_rejects_noncanonical_founders() fail {
  let t = Terms { ..f.terms(2), founders: list.reverse(f.terms(2).founders) }
  minted(t, f.mint_tx(t))
}

test mint_rejects_wrong_beneficiary_key() fail {
  let t = Terms {
    ..f.terms(2),
    founders: [
      Founder {
        key_hash: f.key_a,
        address: address.from_verification_key(f.key_b),
      },
    ],
  }
  minted(t, f.mint_tx(t))
}

test mint_rejects_invalid_period() fail {
  let t = Terms { ..f.terms(2), end_slot: 99 }
  minted(t, f.mint_tx(t))
}

test mint_rejects_reserve_overdraw() fail {
  let t = Terms { ..f.terms(2), reserve: 1000000001 }
  minted(t, f.mint_tx(t))
}

test contracts_library_rejects_wrong_accreditor() fail {
  let t = f.terms(2)
  accredited(
    t,
    Transaction { ..f.accredit_tx(t), extra_signatories: [f.key_a] },
  )
}

test accreditation_rejects_withdrawal_in_place_of_key_signature() fail {
  let t = f.terms(2)
  accredited(
    t,
    Transaction {
      ..f.accredit_tx(t),
      extra_signatories: [],
      withdrawals: [Pair(address.VerificationKey(f.accreditor), 0)],
    },
  )
}

test accreditation_rejects_before_start() fail {
  let t = f.terms(2)
  accredited(
    t,
    Transaction {
      ..f.accredit_tx(t),
      validity_range: interval.between(99000, 99999),
    },
  )
}

test accreditation_rejects_after_end() fail {
  let t = f.terms(2)
  accredited(
    t,
    Transaction {
      ..f.accredit_tx(t),
      validity_range: interval.between(200000, 201000),
    },
  )
}

test accreditation_rejects_crossing_end() fail {
  let t = f.terms(2)
  accredited(
    t,
    Transaction {
      ..f.accredit_tx(t),
      validity_range: interval.between(199000, 201000),
    },
  )
}

test accreditation_rejects_unbounded() fail {
  let t = f.terms(2)
  accredited(
    t,
    Transaction { ..f.accredit_tx(t), validity_range: interval.after(100000) },
  )
}

test accreditation_rejects_changed_period() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let next = State { ..state, terms: Terms { ..t, period: "other-period" } }
  let tx = Transaction {
    ..f.accredit_tx(t),
    outputs: [f.box(t, next, t.treasury)],
  }
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(rules.initial_state(t)),
    Accredit { counts: next.counts, evidence: next.evidence },
    f.reference(1),
    tx,
  )
}

test accreditation_rejects_changed_founders() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let next = State {
    ..state,
    terms: Terms { ..t, founders: list.take(t.founders, 1) },
  }
  let tx = Transaction {
    ..f.accredit_tx(t),
    outputs: [f.box(t, next, t.treasury)],
  }
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(rules.initial_state(t)),
    Accredit { counts: next.counts, evidence: next.evidence },
    f.reference(1),
    tx,
  )
}

test accreditation_rejects_changed_criterion() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let next = State { ..state, terms: Terms { ..t, criterion: Signed } }
  let tx = Transaction {
    ..f.accredit_tx(t),
    outputs: [f.box(t, next, t.treasury)],
  }
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(rules.initial_state(t)),
    Accredit { counts: next.counts, evidence: next.evidence },
    f.reference(1),
    tx,
  )
}

test accreditation_rejects_missing_count() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let next = State { ..state, counts: list.take(state.counts, 1) }
  let tx = Transaction {
    ..f.accredit_tx(t),
    outputs: [f.box(t, next, t.treasury)],
  }
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(rules.initial_state(t)),
    Accredit { counts: next.counts, evidence: next.evidence },
    f.reference(1),
    tx,
  )
}

test accreditation_rejects_duplicate_count() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  expect [a, _] = state.counts
  let next = State { ..state, counts: [a, a] }
  let tx = Transaction {
    ..f.accredit_tx(t),
    outputs: [f.box(t, next, t.treasury)],
  }
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(rules.initial_state(t)),
    Accredit { counts: next.counts, evidence: next.evidence },
    f.reference(1),
    tx,
  )
}

test accreditation_rejects_negative_count() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  expect [a, b] = state.counts
  let next = State { ..state, counts: [Contribution { ..a, count: -1 }, b] }
  let tx = Transaction {
    ..f.accredit_tx(t),
    outputs: [f.box(t, next, t.treasury)],
  }
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(rules.initial_state(t)),
    Accredit { counts: next.counts, evidence: next.evidence },
    f.reference(1),
    tx,
  )
}

test accreditation_rejects_bad_evidence() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let next = State { ..state, evidence: #"" }
  let tx = Transaction {
    ..f.accredit_tx(t),
    outputs: [f.box(t, next, t.treasury)],
  }
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(rules.initial_state(t)),
    Accredit { counts: next.counts, evidence: next.evidence },
    f.reference(1),
    tx,
  )
}

test accreditation_rejects_fee_from_treasury() fail {
  let t = f.terms(2)
  accredited(
    t,
    Transaction {
      ..f.accredit_tx(t),
      outputs: [f.box(t, f.counted(t), t.treasury - 100000)],
    },
  )
}

test accreditation_rejects_replay() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let tx = f.close_tx(t, state)
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    list.length(t.founders),
    Some(state),
    Accredit { counts: state.counts, evidence: state.evidence },
    f.reference(1),
    tx,
  )
}

test close_rejects_n_minus_one_signatures() fail {
  let t = f.terms(3)
  let state = f.counted(t)
  closed(
    t,
    state,
    Transaction {
      ..f.close_tx(t, state),
      extra_signatories: [f.key_a, f.key_b],
    },
  )
}

test close_rejects_duplicate_signature_instead_of_missing_key() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  closed(
    t,
    state,
    Transaction {
      ..f.close_tx(t, state),
      extra_signatories: [f.key_a, f.key_a],
    },
  )
}

test close_rejects_early_close() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  closed(
    t,
    state,
    Transaction {
      ..f.close_tx(t, state),
      validity_range: interval.between(199000, 199999),
    },
  )
}

test close_rejects_501_299() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let tx = f.close_tx(t, state)
  expect [box, a, b] = tx.outputs
  let a = Output { ..a, value: assets.from_lovelace(501000000) }
  let b = Output { ..b, value: assets.from_lovelace(299000000) }
  closed(t, state, Transaction { ..tx, outputs: [box, a, b] })
}

test close_rejects_wrong_payment_address() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let tx = f.close_tx(t, state)
  expect [box, a, b] = tx.outputs
  let a = Output { ..a, address: address.from_verification_key(f.key_c) }
  closed(t, state, Transaction { ..tx, outputs: [box, a, b] })
}

test close_rejects_fee_from_payout() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let tx = f.close_tx(t, state)
  expect [box, a, b] = tx.outputs
  let a = Output { ..a, value: assets.from_lovelace(499900000) }
  closed(t, state, Transaction { ..tx, outputs: [box, a, b] })
}

test close_rejects_reserve_diversion() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let tx = f.close_tx(t, state)
  expect [box, a, b] = tx.outputs
  let box = Output {
    ..box,
    value: rules.state_value(f.policy, f.token, t.reserve - 1),
  }
  closed(t, state, Transaction { ..tx, outputs: [box, a, b] })
}

test close_rejects_extra_token_in_box() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let tx = f.close_tx(t, state)
  expect [box, a, b] = tx.outputs
  let box = Output {
    ..box,
    value: box.value |> assets.add(f.policy, "other", 1),
  }
  closed(t, state, Transaction { ..tx, outputs: [box, a, b] })
}

test close_rejects_datum_change() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let tx = f.close_tx(t, state)
  expect [box, a, b] = tx.outputs
  let box = Output {
    ..box,
    datum: InlineDatum(State { ..state, phase: Closed, evidence: f.policy }),
  }
  closed(t, state, Transaction { ..tx, outputs: [box, a, b] })
}

test close_rejects_duplicate_beneficiary_output() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let tx = f.close_tx(t, state)
  expect [box, a, b] = tx.outputs
  closed(t, state, Transaction { ..tx, outputs: [box, a, a, b] })
}

test close_rejects_burn_of_state_token() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  closed(
    t,
    state,
    Transaction {
      ..f.close_tx(t, state),
      mint: assets.from_asset(f.policy, f.token, -1),
    },
  )
}

test close_rejects_second_state_input() fail {
  let t = f.terms(2)
  let state = f.counted(t)
  let tx = f.close_tx(t, state)
  expect [a, fee] = tx.inputs
  closed(t, state, Transaction { ..tx, inputs: [a, a, fee] })
}

test close_rejects_second_close() fail {
  let t = f.terms(2)
  let state = State { ..f.counted(t), phase: Closed }
  closed(t, state, f.close_tx(t, state))
}

test close_rejects_unaccredited_open_state() fail {
  let t = f.terms(2)
  let state = rules.initial_state(t)
  closed(t, state, f.close_tx(t, state))
}

test close_rejects_positive_dust() fail {
  let t = Terms { ..f.terms(3), treasury: 1000001, reserve: 1000000 }
  let state = f.counted(t)
  closed(t, state, f.close_tx(t, state))
}

test close_accepts_zero_distributable_without_zero_outputs() {
  let t = Terms { ..f.terms(3), treasury: 100000000, reserve: 100000000 }
  let state = f.counted(t)
  closed(t, state, f.close_tx(t, state))
}

test close_accepts_all_zero_contributions_with_equal_fallback() {
  let t = f.terms(3)
  let state = State { ..f.counted(t), counts: rules.initial_state(t).counts }
  closed(t, state, f.close_tx(t, state))
}

test close_accepts_equal_policy() {
  let t = Terms { ..f.terms(3), mode: Equal }
  let state = f.counted(t)
  closed(t, state, f.close_tx(t, state))
}

// The bound is a script parameter: client bypass cannot change it mid-period.
test founder_limit_accepts_exact_boundary() {
  let t = f.terms(3)
  treasury.mint(f.reference(0), f.token, t, 3, 0, f.policy, f.mint_tx(t))
}

test founder_limit_rejects_mint_n_plus_one() fail {
  let t = f.terms(4)
  treasury.mint(f.reference(0), f.token, t, 3, 0, f.policy, f.mint_tx(t))
}

test founder_limit_rejects_zero_bound() fail {
  let t = f.terms(1)
  treasury.mint(f.reference(0), f.token, t, 0, 0, f.policy, f.mint_tx(t))
}

test founder_limit_rejects_accredit_n_plus_one() fail {
  let t = f.terms(4)
  let state = f.counted(t)
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    3,
    Some(rules.initial_state(t)),
    Accredit { counts: state.counts, evidence: state.evidence },
    f.reference(1),
    f.accredit_tx(t),
  )
}

test founder_limit_rejects_close_n_plus_one() fail {
  let t = f.terms(4)
  let state = f.counted(t)
  treasury.spend(
    f.reference(0),
    f.token,
    t,
    3,
    Some(state),
    Close,
    f.reference(1),
    f.close_tx(t, state),
  )
}

// A fourth key is otherwise valid, so the same shape only fails at the cap.
test founder_limit_four_person_fixture_is_valid_at_four() {
  let t = f.terms(4)
  treasury.mint(f.reference(0), f.token, t, 4, 0, f.policy, f.mint_tx(t))
}
