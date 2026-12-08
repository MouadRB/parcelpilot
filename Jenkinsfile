// ParcelPilot CI/CD (Part 7): GitHub push -> test -> build -> Trivy scan -> push to ECR -> deploy to EKS.
// Runs on the Jenkins EC2 server of terraform/jenkins.tf (Docker, Node 22, Trivy, kubectl and the AWS CLI
// installed by its user-data; AWS access through the instance role LabRole, so no AWS key is stored).
// Only the images touched since the last successful build are rebuilt (scripts/ci/changed-services.sh).
// Each stage calls a script of scripts/ci/, so every step can also be run by hand.
pipeline {
  agent any

  options {
    timestamps()
    disableConcurrentBuilds()          // two deployments of the same service must not overlap
    buildDiscarder(logRotator(numToKeepStr: '20'))
    timeout(time: 45, unit: 'MINUTES')
  }

  parameters {
    string(name: 'SERVICES', defaultValue: 'auto',
           description: 'auto = images changed since the last successful build; all; or a list such as "order-service storefront"')
    booleanParam(name: 'DEPLOY', defaultValue: true, description: 'Roll the new images out to the EKS cluster')
  }

  environment {
    AWS_REGION      = "${env.AWS_REGION ?: 'us-east-1'}"
    TRIVY_EXIT_CODE = '0'                // 0 = report only (mini-project setting); 1 = block on HIGH/CRITICAL
    TRIVY_SEVERITY  = 'HIGH,CRITICAL'
  }

  stages {
    stage('Checkout') {
      steps {
        checkout scm
        script {
          // image tag = build number + commit: unique, and traceable back to the code
          env.TAG = "${env.BUILD_NUMBER}-${env.GIT_COMMIT.take(7)}"
          env.IMAGES = sh(returnStdout: true, script: '''
            scripts/ci/changed-services.sh "${SERVICES:-auto}" "${GIT_PREVIOUS_SUCCESSFUL_COMMIT:-}" HEAD | tr '\\n' ' '
          ''').trim()
          if (!env.REGISTRY) {
            env.REGISTRY = sh(returnStdout: true, script: '''
              echo "$(aws sts get-caller-identity --query Account --output text).dkr.ecr.${AWS_REGION}.amazonaws.com"
            ''').trim()
          }
          currentBuild.description = "${env.TAG}: ${env.IMAGES ?: 'no image to rebuild'}"
          echo "Images to rebuild: ${env.IMAGES ?: 'none (only docs, infrastructure or manifests changed)'}"
        }
      }
    }

    stage('Test') {
      when { expression { env.IMAGES } }
      steps {
        // unit + integration tests (Testcontainers starts PostgreSQL and DynamoDB Local in Docker)
        sh '''
          npm ci --no-audit --no-fund
          npx tsc -b
          npx vitest run --reporter=default --reporter=junit --outputFile.junit=reports/junit.xml
        '''
      }
    }

    stage('Build images') {
      when { expression { env.IMAGES } }
      steps { sh 'scripts/ci/images.sh build "$TAG" $IMAGES' }
    }

    stage('Trivy scan') {
      when { expression { env.IMAGES } }
      steps { sh 'scripts/ci/images.sh scan "$TAG" $IMAGES' }
    }

    stage('Push to ECR') {
      when { expression { env.IMAGES } }
      steps { sh 'scripts/ci/images.sh push "$TAG" $IMAGES' }
    }

    stage('Deploy to EKS') {
      when { expression { env.IMAGES && params.DEPLOY != false } }
      steps {
        // rolling update with the restricted jenkins-deployer identity; rolled back if not Ready in 180 s
        sh 'scripts/ci/deploy.sh "$TAG" $IMAGES'
      }
    }
  }

  post {
    always {
      junit allowEmptyResults: true, testResults: 'reports/junit.xml'
      archiveArtifacts allowEmptyArchive: true, artifacts: 'trivy-reports/*'
      // keep the 30 GiB disk from filling up with old image layers
      sh 'docker image prune -af --filter "until=24h" >/dev/null 2>&1 || true'
      cleanWs()
    }
  }
}
