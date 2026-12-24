# 북이랑 운영 설정 체크리스트

코드로는 할 수 없고, Vercel 프로젝트의 환경 변수(Settings → Environment Variables)에 직접 넣어야 하는 값들입니다.
값을 바꾼 뒤에는 다시 배포(Redeploy)해야 적용됩니다.

## 꼭 필요한 것

| 이름 | 무엇에 쓰나 | 없으면 |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | 도란이 대화, 책 읽기, 리포트, 첨삭 | 앱이 동작하지 않음 |
| `OPENAI_API_KEY` | 도란이 목소리, 말 → 글자 (실시간 받아 적기 포함) | 브라우저 기본 목소리·음성 인식으로 대신함 |
| `SUPABASE_URL` | 사용량 기록, 하루 비용 상한, 호출 횟수 제한 | **비용 상한과 횟수 제한이 작동하지 않음** |
| `SUPABASE_SERVICE_ROLE_KEY` | 위와 같음 (서버만 쓰는 비밀 키) | 위와 같음 |

- `SUPABASE_URL` 값: `https://vatqcnwpkhnatvhkobap.supabase.co` (Supabase의 iux-haru 프로젝트)
- `SUPABASE_SERVICE_ROLE_KEY` 값: Supabase 대시보드 → iux-haru → Project Settings → API Keys의 service_role(secret) 키.
  이 키는 브라우저나 저장소에 절대 넣지 않습니다.
- 표와 함수(`booktalk_usage`, `booktalk_guard`)는 이미 만들어져 있습니다. 다시 만들 때는 `docs/usage.sql`을 실행합니다.

## 있으면 좋은 것

| 이름 | 기본값 | 설명 |
| --- | --- | --- |
| `LIMIT_DAILY_KRW` | 코드의 기본값 | 하루 전체 비용 상한(원) |
| `LIMIT_IP_PER_DAY`, `LIMIT_CHILD_PER_DAY` | 코드의 기본값 | 하루 호출 횟수 제한 |
| `ALLOWED_ORIGINS` | 없음 | 이 주소에서 온 요청만 받음 (예: `https://book.iux.kr`) |
| `RESEND_API_KEY`, `MAIL_FROM` | 없음 | 부모님 이메일 리포트 발송 |
| `OPENAI_LIVE_STT_MODEL` | `gpt-live-transcribe` | 말하는 동안 받아 적기 모델 |

## 설정이 됐는지 확인하는 법

1. 앱에서 대화를 한 번 합니다.
2. Supabase → iux-haru → Table Editor → `booktalk_usage`에 줄이 생겼는지 봅니다.
3. 주소 끝에 `?debug`를 붙여 대화하면 단계별 걸린 시간과, 말 → 글자가 "실시간"인지 "녹음 올림"인지 나옵니다.
