import Std
namespace MAO.ScriptBoundary

inductive Origin where
  | current | other | foreman | missing
  deriving DecidableEq
inductive Trigger where
  | transient | fault | unknown
  deriving DecidableEq
inductive Budget where
  | openBudget | spent
  deriving DecidableEq
inductive Action where
  | repair | dispatch | foreman | escalate | retry | hold | reconcile
  deriving DecidableEq
inductive Responsible where
  | author | foreman
  deriving DecidableEq
structure Decision where
  action : Action
  owner : Responsible
  seconds : Nat
  deriving DecidableEq

-- Data only, generated from the production MRL evaluator.
def decisions : Origin → Trigger → Budget → Budget → List Decision
-- BEGIN TABLE
-- Revision sha256:6445855aa675daf23dcee35fdb319875ccd39dd6778da3c745107c6c6ff128f4
  | .current, .transient, .openBudget, .openBudget => [⟨.retry, .author, 0⟩]
  | .current, .transient, .openBudget, .spent => [⟨.escalate, .foreman, 60⟩]
  | .current, .transient, .spent, .openBudget => [⟨.repair, .author, 300⟩]
  | .current, .transient, .spent, .spent => [⟨.escalate, .foreman, 60⟩]
  | .current, .fault, .openBudget, .openBudget => [⟨.repair, .author, 300⟩]
  | .current, .fault, .openBudget, .spent => [⟨.escalate, .foreman, 60⟩]
  | .current, .fault, .spent, .openBudget => [⟨.repair, .author, 300⟩]
  | .current, .fault, .spent, .spent => [⟨.escalate, .foreman, 60⟩]
  | .current, .unknown, .openBudget, .openBudget => [⟨.reconcile, .author, 60⟩]
  | .current, .unknown, .openBudget, .spent => [⟨.reconcile, .author, 60⟩]
  | .current, .unknown, .spent, .openBudget => [⟨.reconcile, .author, 60⟩]
  | .current, .unknown, .spent, .spent => [⟨.reconcile, .author, 60⟩]
  | .other, .transient, .openBudget, .openBudget => [⟨.retry, .author, 0⟩]
  | .other, .transient, .openBudget, .spent => [⟨.escalate, .foreman, 60⟩]
  | .other, .transient, .spent, .openBudget => [⟨.dispatch, .author, 60⟩]
  | .other, .transient, .spent, .spent => [⟨.escalate, .foreman, 60⟩]
  | .other, .fault, .openBudget, .openBudget => [⟨.dispatch, .author, 60⟩]
  | .other, .fault, .openBudget, .spent => [⟨.escalate, .foreman, 60⟩]
  | .other, .fault, .spent, .openBudget => [⟨.dispatch, .author, 60⟩]
  | .other, .fault, .spent, .spent => [⟨.escalate, .foreman, 60⟩]
  | .other, .unknown, .openBudget, .openBudget => [⟨.reconcile, .author, 60⟩]
  | .other, .unknown, .openBudget, .spent => [⟨.reconcile, .author, 60⟩]
  | .other, .unknown, .spent, .openBudget => [⟨.reconcile, .author, 60⟩]
  | .other, .unknown, .spent, .spent => [⟨.reconcile, .author, 60⟩]
  | .foreman, .transient, .openBudget, .openBudget => [⟨.retry, .author, 0⟩]
  | .foreman, .transient, .openBudget, .spent => [⟨.escalate, .foreman, 60⟩]
  | .foreman, .transient, .spent, .openBudget => [⟨.foreman, .author, 60⟩]
  | .foreman, .transient, .spent, .spent => [⟨.escalate, .foreman, 60⟩]
  | .foreman, .fault, .openBudget, .openBudget => [⟨.foreman, .author, 60⟩]
  | .foreman, .fault, .openBudget, .spent => [⟨.escalate, .foreman, 60⟩]
  | .foreman, .fault, .spent, .openBudget => [⟨.foreman, .author, 60⟩]
  | .foreman, .fault, .spent, .spent => [⟨.escalate, .foreman, 60⟩]
  | .foreman, .unknown, .openBudget, .openBudget => [⟨.reconcile, .author, 60⟩]
  | .foreman, .unknown, .openBudget, .spent => [⟨.reconcile, .author, 60⟩]
  | .foreman, .unknown, .spent, .openBudget => [⟨.reconcile, .author, 60⟩]
  | .foreman, .unknown, .spent, .spent => [⟨.reconcile, .author, 60⟩]
  | .missing, .transient, .openBudget, .openBudget => [⟨.hold, .foreman, 60⟩]
  | .missing, .transient, .openBudget, .spent => [⟨.hold, .foreman, 60⟩]
  | .missing, .transient, .spent, .openBudget => [⟨.hold, .foreman, 60⟩]
  | .missing, .transient, .spent, .spent => [⟨.hold, .foreman, 60⟩]
  | .missing, .fault, .openBudget, .openBudget => [⟨.hold, .foreman, 60⟩]
  | .missing, .fault, .openBudget, .spent => [⟨.hold, .foreman, 60⟩]
  | .missing, .fault, .spent, .openBudget => [⟨.hold, .foreman, 60⟩]
  | .missing, .fault, .spent, .spent => [⟨.hold, .foreman, 60⟩]
  | .missing, .unknown, .openBudget, .openBudget => [⟨.hold, .foreman, 60⟩]
  | .missing, .unknown, .openBudget, .spent => [⟨.hold, .foreman, 60⟩]
  | .missing, .unknown, .spent, .openBudget => [⟨.hold, .foreman, 60⟩]
  | .missing, .unknown, .spent, .spent => [⟨.hold, .foreman, 60⟩]
-- END TABLE

def contract (o : Origin) (t : Trigger) (w r : Budget) : Decision :=
  if o = .missing then ⟨.hold, .foreman, 60⟩
  else if t = .unknown then ⟨.reconcile, .author, 60⟩
  else if r = .spent then ⟨.escalate, .foreman, 60⟩
  else if t = .transient ∧ w = .openBudget then ⟨.retry, .author, 0⟩
  else match o with
  | .current => ⟨.repair, .author, 300⟩
  | .other => ⟨.dispatch, .author, 60⟩
  | .foreman => ⟨.foreman, .author, 60⟩
  | .missing => ⟨.hold, .foreman, 60⟩

theorem exact_decision (o : Origin) (t : Trigger) (w r : Budget) :
    decisions o t w r = [contract o t w r] := by
  cases o <;> cases t <;> cases w <;> cases r <;> rfl

theorem total_unique (o : Origin) (t : Trigger) (w r : Budget) :
    ∃ d, d ∈ decisions o t w r ∧ ∀ x, x ∈ decisions o t w r → x = d := by
  rw [exact_decision]
  exact ⟨_, List.mem_singleton_self _, fun _ h => List.mem_singleton.mp h⟩

def safeguards (o : Origin) (t : Trigger) (w r : Budget) (d : Decision) : Bool :=
  (if d.action == .retry then t == .transient && o != .missing && w == .openBudget && r == .openBudget
   else decide (0 < d.seconds ∧ d.seconds ≤ 300)) &&
  (o != .missing || (d.owner == .foreman && d.action == .hold)) &&
  (t != .unknown || (d.action == .reconcile || d.action == .hold)) &&
  (d.action != .repair || o == .current) &&
  (d.action != .dispatch || o == .other) &&
  (o != .foreman || (d.action != .repair && d.action != .dispatch))

theorem guarded (o : Origin) (t : Trigger) (w r : Budget) (d : Decision)
    (h : d ∈ decisions o t w r) : safeguards o t w r d = true := by
  rw [exact_decision, List.mem_singleton] at h
  subst d
  cases o <;> cases t <;> cases w <;> cases r <;> decide

def available (n limit : Nat) : Budget := if n < limit then .openBudget else .spent
theorem retry_bounded (o : Origin) (t : Trigger) (waits repairs : Nat) (d : Decision)
    (mem : d ∈ decisions o t (available waits 5) (available repairs 2))
    (retry : d.action = .retry) : waits < 5 ∧ repairs < 2 := by
  have h := guarded o t _ _ d mem
  simp [safeguards, retry, available] at h
  by_cases a : waits < 5 <;> by_cases b : repairs < 2 <;> simp_all

#print axioms exact_decision
#print axioms total_unique
#print axioms guarded
#print axioms retry_bounded
end MAO.ScriptBoundary
