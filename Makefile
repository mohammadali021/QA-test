.PHONY: up up-prod down down-prod dev install backend frontend stack logs clean-cache certs \
	images-build-save images-deps-save images-load

certs:
	./scripts/generate-dev-certs.sh

images-build-save:
	./scripts/build-save-app-images.sh

images-deps-save:
	./scripts/pull-save-deps-images.sh

images-load:
	./scripts/load-images.sh

up: certs
	docker compose up -d --build
	@echo ""
	@echo "UI:       https://127.0.0.1"
	@echo "API:      http://127.0.0.1:8888"
	@echo "Grafana:  http://127.0.0.1:3000"
	@echo "Prometheus: http://127.0.0.1:9090"

# Production on target server (after make images-load) — no build
# If .env is missing: copied from .env.prod.example
up-prod:
	mkdir -p data
	@test -f .env || (cp .env.prod.example .env && echo "ساخته شد: .env از .env.prod.example — حتماً SECRET و پسورد را عوض کنید")
	HOST_PROJECT_ROOT="$(CURDIR)" docker compose -f docker-compose-prod.yml --env-file .env up -d
	@echo ""
	@echo "UI:       https://127.0.0.1  (self-signed)"
	@echo "API:      http://127.0.0.1:8888"
	@echo "Grafana:  http://127.0.0.1:3000"
	@echo "Prometheus: http://127.0.0.1:9090"

down:
	docker compose down

down-prod:
	docker compose -f docker-compose-prod.yml down

stack:
	docker compose up -d prometheus grafana

dev: certs
	docker compose up -d prometheus grafana backend
	cd frontend && npm run dev

install:
	cd frontend && npm install
	pip install -r backend/requirements.txt

backend:
	cd backend && python manage.py runserver 0.0.0.0:8888

frontend: certs
	cd frontend && npm run dev

logs:
	docker compose logs -f backend frontend prometheus grafana

build-ui:
	cd frontend && npm install && npm run build

clean-cache:
	rm -rf data/specs data/sessions data/runs data/scripts
	mkdir -p data/specs data/sessions data/runs data/scripts
	@echo "کش data/ پاک شد — دوباره sync و لاگین کنید"
