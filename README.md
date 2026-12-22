# MOSAIC 설치 순서

## 1. Supabase (자료 저장 서버)
1. supabase.com 에서 새 프로젝트를 만든다. (지역: Seoul)
2. SQL Editor 에 `schema.sql` 전체를 붙여넣고 Run.
3. Authentication → Users → Add user 로 내 이메일·비밀번호 계정 생성 (Auto Confirm 켜기).
4. Authentication 설정에서 **Allow new users to sign up 을 끈다.** (남이 가입하지 못하게)
5. Project Settings → API 에서 Project URL 과 anon(publishable) 키를 복사해 `config.js` 에 넣는다.
   - service_role / secret 키는 절대 넣지 않는다.

## 2. GitHub Pages (접속 주소)
1. GitHub 에 새 저장소 `mosaic` 를 만들고, 이 폴더의 파일을 모두 올린다.
2. Settings → Pages → Branch: `main` / `(root)` → Save.
3. 몇 분 뒤 `https://<아이디>.github.io/mosaic/` 로 접속해 로그인.

## 3. 앱으로 설치
- Android/PC Chrome: 메뉴 → 앱 설치
- iPhone/iPad Safari: 공유 → 홈 화면에 추가

## 알아둘 것
- 무료 플랜: 파일 저장 1GB, 전송량 월 5GB, 1주일간 사용이 없으면 프로젝트 일시정지(대시보드에서 다시 켬).
- 무료 플랜에는 자동 백업이 없다. 메뉴의 "전체 백업 내려받기"를 주기적으로 실행한다. (200MB 단위로 나뉨)
- 백업 복원(가져오기) 기능은 아직 없다.
- 웹사이트 주소는 이미지 파일을 직접 받을 수 있을 때만 이미지로 저장되고, 아니면 링크로 보관된다.
- 휴대폰 "공유" 메뉴에서 바로 담기는 아직 지원하지 않는다.
- 파일을 고쳐 다시 올린 뒤에는 새로고침하면 반영된다.
