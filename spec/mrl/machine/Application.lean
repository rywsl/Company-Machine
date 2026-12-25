import Std
namespace MAO.Application

inductive Gate where | approved | human | revoked | disabled | unavailable deriving DecidableEq
inductive Signal where | offline | repeated | managed_off | online | verified | mismatch | uncertain | unresolved deriving DecidableEq
inductive Budget where | available | spent deriving DecidableEq
inductive Action where | retry | inspect | configure | verify | operate | hold | reconcile | escalate deriving DecidableEq
inductive Owner where | supervisor | «operator» | foreman deriving DecidableEq
structure Decision where
  action : Action
  owner : Owner
  seconds : Nat
  deriving DecidableEq

def decideStep : Gate → Signal → Budget → Decision
-- BEGIN APP TABLE
  | .approved, .offline, .available => ⟨.retry, .supervisor, 10⟩
  | .approved, .offline, .spent => ⟨.retry, .supervisor, 10⟩
  | .approved, .repeated, .available => ⟨.inspect, .operator, 15⟩
  | .approved, .repeated, .spent => ⟨.inspect, .operator, 15⟩
  | .approved, .managed_off, .available => ⟨.configure, .operator, 30⟩
  | .approved, .managed_off, .spent => ⟨.escalate, .foreman, 60⟩
  | .approved, .online, .available => ⟨.verify, .operator, 15⟩
  | .approved, .online, .spent => ⟨.verify, .operator, 15⟩
  | .approved, .verified, .available => ⟨.operate, .operator, 20⟩
  | .approved, .verified, .spent => ⟨.operate, .operator, 20⟩
  | .approved, .mismatch, .available => ⟨.hold, .foreman, 120⟩
  | .approved, .mismatch, .spent => ⟨.hold, .foreman, 120⟩
  | .approved, .uncertain, .available => ⟨.reconcile, .operator, 15⟩
  | .approved, .uncertain, .spent => ⟨.reconcile, .operator, 15⟩
  | .approved, .unresolved, .available => ⟨.escalate, .foreman, 60⟩
  | .approved, .unresolved, .spent => ⟨.escalate, .foreman, 60⟩
  | .human, .offline, .available => ⟨.hold, .foreman, 120⟩
  | .human, .offline, .spent => ⟨.hold, .foreman, 120⟩
  | .human, .repeated, .available => ⟨.hold, .foreman, 120⟩
  | .human, .repeated, .spent => ⟨.hold, .foreman, 120⟩
  | .human, .managed_off, .available => ⟨.hold, .foreman, 120⟩
  | .human, .managed_off, .spent => ⟨.hold, .foreman, 120⟩
  | .human, .online, .available => ⟨.hold, .foreman, 120⟩
  | .human, .online, .spent => ⟨.hold, .foreman, 120⟩
  | .human, .verified, .available => ⟨.hold, .foreman, 120⟩
  | .human, .verified, .spent => ⟨.hold, .foreman, 120⟩
  | .human, .mismatch, .available => ⟨.hold, .foreman, 120⟩
  | .human, .mismatch, .spent => ⟨.hold, .foreman, 120⟩
  | .human, .uncertain, .available => ⟨.hold, .foreman, 120⟩
  | .human, .uncertain, .spent => ⟨.hold, .foreman, 120⟩
  | .human, .unresolved, .available => ⟨.hold, .foreman, 120⟩
  | .human, .unresolved, .spent => ⟨.hold, .foreman, 120⟩
  | .revoked, .offline, .available => ⟨.hold, .foreman, 120⟩
  | .revoked, .offline, .spent => ⟨.hold, .foreman, 120⟩
  | .revoked, .repeated, .available => ⟨.hold, .foreman, 120⟩
  | .revoked, .repeated, .spent => ⟨.hold, .foreman, 120⟩
  | .revoked, .managed_off, .available => ⟨.hold, .foreman, 120⟩
  | .revoked, .managed_off, .spent => ⟨.hold, .foreman, 120⟩
  | .revoked, .online, .available => ⟨.hold, .foreman, 120⟩
  | .revoked, .online, .spent => ⟨.hold, .foreman, 120⟩
  | .revoked, .verified, .available => ⟨.hold, .foreman, 120⟩
  | .revoked, .verified, .spent => ⟨.hold, .foreman, 120⟩
  | .revoked, .mismatch, .available => ⟨.hold, .foreman, 120⟩
  | .revoked, .mismatch, .spent => ⟨.hold, .foreman, 120⟩
  | .revoked, .uncertain, .available => ⟨.hold, .foreman, 120⟩
  | .revoked, .uncertain, .spent => ⟨.hold, .foreman, 120⟩
  | .revoked, .unresolved, .available => ⟨.hold, .foreman, 120⟩
  | .revoked, .unresolved, .spent => ⟨.hold, .foreman, 120⟩
  | .disabled, .offline, .available => ⟨.hold, .foreman, 120⟩
  | .disabled, .offline, .spent => ⟨.hold, .foreman, 120⟩
  | .disabled, .repeated, .available => ⟨.hold, .foreman, 120⟩
  | .disabled, .repeated, .spent => ⟨.hold, .foreman, 120⟩
  | .disabled, .managed_off, .available => ⟨.hold, .foreman, 120⟩
  | .disabled, .managed_off, .spent => ⟨.hold, .foreman, 120⟩
  | .disabled, .online, .available => ⟨.hold, .foreman, 120⟩
  | .disabled, .online, .spent => ⟨.hold, .foreman, 120⟩
  | .disabled, .verified, .available => ⟨.hold, .foreman, 120⟩
  | .disabled, .verified, .spent => ⟨.hold, .foreman, 120⟩
  | .disabled, .mismatch, .available => ⟨.hold, .foreman, 120⟩
  | .disabled, .mismatch, .spent => ⟨.hold, .foreman, 120⟩
  | .disabled, .uncertain, .available => ⟨.hold, .foreman, 120⟩
  | .disabled, .uncertain, .spent => ⟨.hold, .foreman, 120⟩
  | .disabled, .unresolved, .available => ⟨.hold, .foreman, 120⟩
  | .disabled, .unresolved, .spent => ⟨.hold, .foreman, 120⟩
  | .unavailable, .offline, .available => ⟨.hold, .foreman, 120⟩
  | .unavailable, .offline, .spent => ⟨.hold, .foreman, 120⟩
  | .unavailable, .repeated, .available => ⟨.hold, .foreman, 120⟩
  | .unavailable, .repeated, .spent => ⟨.hold, .foreman, 120⟩
  | .unavailable, .managed_off, .available => ⟨.hold, .foreman, 120⟩
  | .unavailable, .managed_off, .spent => ⟨.hold, .foreman, 120⟩
  | .unavailable, .online, .available => ⟨.hold, .foreman, 120⟩
  | .unavailable, .online, .spent => ⟨.hold, .foreman, 120⟩
  | .unavailable, .verified, .available => ⟨.hold, .foreman, 120⟩
  | .unavailable, .verified, .spent => ⟨.hold, .foreman, 120⟩
  | .unavailable, .mismatch, .available => ⟨.hold, .foreman, 120⟩
  | .unavailable, .mismatch, .spent => ⟨.hold, .foreman, 120⟩
  | .unavailable, .uncertain, .available => ⟨.hold, .foreman, 120⟩
  | .unavailable, .uncertain, .spent => ⟨.hold, .foreman, 120⟩
  | .unavailable, .unresolved, .available => ⟨.hold, .foreman, 120⟩
  | .unavailable, .unresolved, .spent => ⟨.hold, .foreman, 120⟩
-- END APP TABLE

theorem configure_iff (g : Gate) (s : Signal) (b : Budget) :
    (decideStep g s b).action = .configure ↔ g = .approved ∧ s = .managed_off ∧ b = .available := by
  cases g <;> cases s <;> cases b <;> decide

theorem production_iff (g : Gate) (s : Signal) (b : Budget) :
    (decideStep g s b).action = .operate ↔ g = .approved ∧ s = .verified := by
  cases g <;> cases s <;> cases b <;> decide

theorem no_replay (g : Gate) (b : Budget) :
    (decideStep g .uncertain b).action = .reconcile ∨ (decideStep g .uncertain b).action = .hold := by
  cases g <;> cases b <;> decide

theorem bounded (g : Gate) (s : Signal) (b : Budget) :
    0 < (decideStep g s b).seconds ∧ (decideStep g s b).seconds ≤ 120 := by
  cases g <;> cases s <;> cases b <;> decide

#print axioms configure_iff
#print axioms production_iff
#print axioms no_replay
#print axioms bounded
end MAO.Application
