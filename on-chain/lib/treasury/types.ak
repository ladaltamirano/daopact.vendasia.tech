use cardano/address.{Address}

pub type Founder {
  Founder { key_hash: ByteArray, address: Address }
}

pub type Mode {
  Equal
  Mixed
}

pub type Criterion {
  Signed
  Paid
}

pub type Phase {
  Open
  Accredited
  Closed
}

pub type Contribution {
  Contribution { key_hash: ByteArray, count: Int }
}

/// Terms are also script parameters: all founders consent to this immutable pact.
/// Slot metadata maps to ledger POSIX milliseconds using a network-specific offset.
pub type Terms {
  Terms {
    version: Int,
    period: ByteArray,
    founders: List<Founder>,
    accreditor: ByteArray,
    treasury: Int,
    reserve: Int,
    minimum_output: Int,
    start_slot: Int,
    end_slot: Int,
    slot_time_zero: Int,
    criterion: Criterion,
    mode: Mode,
  }
}

pub type State {
  State {
    terms: Terms,
    phase: Phase,
    counts: List<Contribution>,
    evidence: ByteArray,
  }
}

pub type Action {
  Accredit { counts: List<Contribution>, evidence: ByteArray }
  Close
}
