/** Shared MRL diagnostic error type kept outside kernel modules to avoid
 * initialization cycles between the core and dependent proof slices. */
export class MrlKernelError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "MrlKernelError";
  }
}
