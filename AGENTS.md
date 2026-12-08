# AI development guidelines
## Scope and safety
- Read the actual current source and local project instructions before making changes. Establish testable acceptance criteria and a baseline commit. State material assumptions; ask only when unresolved decisions materially affect the result.
- Make the smallest change that solves the requested problem. Avoid unrelated refactors, features, dependencies and speculative abstraction. Preserve behavior, security, compatibility, data and existing contracts. Do not weaken tests to obtain a pass.
- Use existing local test tooling; reproduce relevant baseline failures separately, test the candidate and inspect the diff. Record actual commands, results, regression coverage, known issues, unresolved blockers and rollback. Never claim a test ran if it did not.
- No upstream live integration, automatic upstream updates, third-party scripts or telemetry, new paid calls, credential disclosure or unnecessary network access. No production deployment, destructive actions, real-data writes, schedule changes or main merge without approval. Existing project requirements take priority.
- For UI changes, preserve approved identity, layout and content unless explicitly requested; compare a more usable proposal against baseline screenshots at matching sizes, check keyboard/mobile/overflow, and obtain visual approval before release.
- Independently authored guidelines inspired by Karpathy coding guidance, gstack QA and design-md practices; no external dependency or copied runtime.
## Project-specific QA
UI 및 파일 처리: 기존 가이드와 허용 규격을 보존한다. 이미지/영상·다중 파일·오류·다운로드·미리보기·브라우저 메모리 및 모바일 검수. 실제 파일을 외부로 전송하지 않는다. 디자인 변경 시 기존 화면과 동일 뷰포트 비교, 가독성 및 접근성 검증.
