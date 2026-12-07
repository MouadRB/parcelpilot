// Load test of Task 7.8 / test T4 (k6). Watch the HPA at the same time:
//   kubectl get hpa,pods -n ecommerce -w
//
// Run (the token must be valid for the whole test: access tokens last 15 min):
//   TOKEN=$(curl -s -X POST http://localhost:8080/auth/login -H 'Content-Type: application/json' \
//     -d '{"email":"admin@ecommerce.local","password":"Admin@12345"}' | jq -r .accessToken)
//   k6 run -e TOKEN=$TOKEN k8s/loadtest/charge.js
// or without installing k6:
//   docker run --rm -i --network host grafana/k6:0.54.0 run -e TOKEN=$TOKEN - < k8s/loadtest/charge.js
//
// Options: -e BASE_URL=http://localhost:30080 (NodePort), -e RAMP=1m -e HOLD=3m -e TARGET=80
import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
const TARGET = Number(__ENV.TARGET || 80);

export const options = {
  stages: [
    { duration: __ENV.RAMP || '1m', target: Math.ceil(TARGET / 4) }, // progressive ramp-up
    { duration: __ENV.HOLD || '3m', target: TARGET }, // high load
    { duration: __ENV.RAMP || '1m', target: 0 }, // ramp-down
  ],
  thresholds: {
    // the system must keep answering while it scales
    http_req_failed: ['rate<0.05'],
  },
};

export default function () {
  const res = http.get(`${BASE_URL}/api/orders?limit=20`, {
    headers: { Authorization: `Bearer ${__ENV.TOKEN}` },
    tags: { name: 'GET /api/orders' },
  });
  check(res, {
    'status 200': (r) => r.status === 200,
    'served by a pod': (r) => !!r.headers['X-Pod-Name'],
  });
}
