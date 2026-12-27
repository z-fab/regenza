# Tests the executor does not write

An executor that writes its own tests can pass them and still get the task wrong. For logic and risk, the coordinator writes the tests first and passes them in `tests`. The format is in [contract.md](contract.md#coordinator-tests).

## Writing a test that proves something

- Start from the request: what the user expects, and not how the solution may work. The test uses the public interface.
- Check what comes out: a value, a file, an answer. A test that only checks that a function was called, or repeats the calculation of the code, passes with the bug.
- One reason to fail for each test, with a name that says it.
- Cover the ordinary case, the limits (empty, one, the last) and the invalid input. Then ask which mistake would still pass, and write the test for it.
- If the project has a list of tests for this work, it is the minimum: add what is missing.
- It has to fail on the base because of the task. Read the error in `failed_on_base`.

## Property tests

Instead of an example, describe a rule that holds for any input. The library generates hundreds of cases and shrinks a failure to the smallest example.

| Language | Library |
| --- | --- |
| Python | Hypothesis |
| JavaScript and TypeScript | fast-check |
| Java | jqwik |
| Rust | proptest |
| Go | rapid |
| .NET | FsCheck |
| Scala | ScalaCheck |

If the project has none, ask the user for permission before you install it, and install it always as a development dependency (`npm install --save-dev fast-check`, for example). If they say no, keep the answer with `init --repo-local --property-tests no`. Then `plan` refuses `property` in this project: use a hidden test with examples.

Properties that often find bugs:

- **Round trip:** `decode(encode(x)) == x`.
- **Invariant:** sorting keeps the size and the elements; a balance never goes negative.
- **Idempotence:** `normalize(normalize(x)) == normalize(x)`.
- **Oracle:** the result equals that of a simple, slow version.
- **Relation between inputs:** adding a filter never makes the list longer.
- **Invalid input:** an expected error, never a crash.

In practice:

- Fix the seed in the test or in the command, so that a failure repeats.
- Limit the number of cases: each criterion has 300 s by default.
- The criteria run without network, so the library must already be a dependency of the project (`setup.symlink` or `setup.command`).
- Keep the library's example database (such as `.hypothesis/`) out of the repository or in `.gitignore`. A criterion that changes files fails with `verification_mutated`.
- Check the run's `baseline`: a new test must fail on the base. `acceptance_passes_on_base` names the criteria that already pass and so prove nothing.

## Tests and implementation in parallel

1. Fix the interface in both briefs: names, signatures, errors and data format.
2. Start the run that writes the tests, with the test folder in `allowed_paths`. Its criterion can only check the syntax, because the implementation does not exist yet.
3. Start the run that implements, without the test folder in `allowed_paths`. Its criterion must work before the tests arrive and run them afterwards, such as a command that runs the whole folder. Do not name the files the other run will create.
4. When both have ended and you have read the tests, join them: `verify --run <implementation> --with-tests-from <tests>`. The run that wrote the tests must be verified. Its files become hidden tests of the implementation, and also apply to `finish`, `run --run` and `deliver`.
5. Deliver both. In the plan of the implementation, `"proof": {"kind": "hidden", "why": "...", "tests_from": "<tests>"}` says that the tests are coming: it is not accepted without them. The tests are not part of the implementation's patch: `deliver` copies them to the project, and the run that wrote them can also deliver them.

If the tests are ready before the implementation starts, pass them in `tests.hidden` in the `plan` instead.
