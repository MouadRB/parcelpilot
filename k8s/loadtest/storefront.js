// Load on the public storefront (Part 10, HPA test): server-rendered pages + the catalog API.
//   k6 run -e BASE_URL=http://<load balancer> k8s/loadtest/storefront.js
// Options: -e TARGET=60 (virtual users at the plateau) -e RAMP=1m -e HOLD=4m
// Used by scripts/hpa-test.sh, which also records the replicas of the HorizontalPodAutoscaler.
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:30080';
const TARGET = Number(__ENV.TARGET || 60);

export const options = {
  stages: [
    { duration: __ENV.RAMP || '1m', target: TARGET }, // ramp-up
    { duration: __ENV.HOLD || '4m', target: TARGET }, // plateau: the HPA adds replicas
    { duration: '30s', target: 0 }, // ramp-down
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'], // under 1% errors while the storefront scales
    // server time (time to first byte): from a laptop, the total duration is dominated by the download over
    // the home connection (measured on EKS: server p95 341 ms, download p95 5 s at ~10 Mbit/s)
    'http_req_waiting{page:home}': ['p(95)<2000'],
  },
};

export default function () {
  const home = http.get(`${BASE_URL}/`, { tags: { page: 'home' } });
  check(home, { 'home 200': (r) => r.status === 200 });
  const catalog = http.get(`${BASE_URL}/api/catalog/products?limit=20`, { tags: { page: 'catalog' } });
  check(catalog, { 'catalog 200': (r) => r.status === 200 });
  sleep(0.2);
}
