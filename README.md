# MOSAIC PWA (GitHub Pages + Supabase)

## 구성 파일
- `index.html` — 메인 보드 & 클릭 시 닫히는 원본 팝업 라이트박스
- `config.js` — Supabase URL / anon key 설정 (입력 완료)
- `manifest.json` — PWA 설치 메타데이터
- `sw.js` — 오프라인 정적 캐시 Service Worker
- `supabase.sql` — 테이블 및 RLS 정책 생성용 SQL
- `icons/icon-192.svg`, `icons/icon-512.svg` — 앱 아이콘

## GitHub Pages 배포 순서
1. GitHub에 새 저장소(예: `mosaic-pwa`)를 만듭니다.
2. 이 폴더의 파일들을 저장소 루트에 업로드합니다.
3. **Settings → Pages → Build and deployment**에서 `Deploy from a branch` (`main` / `/root`)를 선택합니다.

## Supabase 준비 순서
1. **SQL Editor**에서 `supabase.sql`을 실행해 `mosaic_folders`, `mosaic_items` 테이블을 만듭니다.
2. **Storage**에서 `mosaic-images` 버킷을 **Public**으로 생성합니다. (`Ctrl+V` 캡처 이미지가 자동으로 업로드됩니다.)
