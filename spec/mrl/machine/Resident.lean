import Std
namespace MAO.Resident

inductive Stage where | attached | probe deriving DecidableEq
inductive Outcome where | ok | failed | cancelled | unknown deriving DecidableEq
inductive Intent where | running | stopped deriving DecidableEq
inductive Evidence where | absent | unknown deriving DecidableEq
inductive Budget where | available | spent deriving DecidableEq
inductive Action where | probe | admit | drain | inspect | retire | backoff | quarantine deriving DecidableEq
inductive Owner where | supervisor | foreman deriving DecidableEq
structure Decision where
  action : Action
  owner : Owner
  seconds : Nat
  deriving DecidableEq

-- BEGIN RESIDENT TABLE
def startup : Stage → Outcome → Decision
  | .attached, .ok => ⟨.probe, .supervisor, 30⟩
  | .attached, .failed => ⟨.drain, .supervisor, 30⟩
  | .attached, .cancelled => ⟨.drain, .supervisor, 30⟩
  | .attached, .unknown => ⟨.inspect, .foreman, 60⟩
  | .probe, .ok => ⟨.admit, .supervisor, 0⟩
  | .probe, .failed => ⟨.drain, .supervisor, 30⟩
  | .probe, .cancelled => ⟨.drain, .supervisor, 30⟩
  | .probe, .unknown => ⟨.inspect, .foreman, 60⟩
def disposition : Intent → Evidence → Budget → Decision
  | .running, .absent, .available => ⟨.backoff, .supervisor, 60⟩
  | .running, .absent, .spent => ⟨.quarantine, .foreman, 300⟩
  | .running, .unknown, .available => ⟨.inspect, .foreman, 60⟩
  | .running, .unknown, .spent => ⟨.inspect, .foreman, 60⟩
  | .stopped, .absent, .available => ⟨.retire, .supervisor, 0⟩
  | .stopped, .absent, .spent => ⟨.retire, .supervisor, 0⟩
  | .stopped, .unknown, .available => ⟨.inspect, .foreman, 60⟩
  | .stopped, .unknown, .spent => ⟨.inspect, .foreman, 60⟩
-- END RESIDENT TABLE

theorem only_after_probe (s : Stage) (o : Outcome) :
    (startup s o).action = .admit ↔ s = .probe ∧ o = .ok := by
  cases s <;> cases o <;> decide

theorem retry_guard (i : Intent) (e : Evidence) (b : Budget) :
    (disposition i e b).action = .backoff ↔ i = .running ∧ e = .absent ∧ b = .available := by
  cases i <;> cases e <;> cases b <;> decide

theorem unknown_stays_owned (i : Intent) (b : Budget) :
    disposition i .unknown b = ⟨.inspect, .foreman, 60⟩ := by
  cases i <;> cases b <;> rfl

-- The expanded custom check chain is finite. A failed or uncertain
-- prefix can never reach admission, regardless of the final health result.
def run : List Outcome → Outcome → Decision
  | [], health => startup .probe health
  | .ok :: tail, health => run tail health
  | outcome :: _, _ => startup .attached outcome

theorem custom_checks (checks : List Outcome) (health : Outcome) :
    (run checks health).action = .admit ↔ (∀ x ∈ checks, x = .ok) ∧ health = .ok := by
  induction checks with
  | nil => simp [run, only_after_probe]
  | cons head tail ih =>
    cases head <;> simp [run, ih, only_after_probe]

#print axioms only_after_probe
#print axioms retry_guard
#print axioms unknown_stays_owned
#print axioms custom_checks
end MAO.Resident
