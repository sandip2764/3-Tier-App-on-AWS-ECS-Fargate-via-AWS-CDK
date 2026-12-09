# 3-Tier App on AWS ECS Fargate via AWS CDK

A 3-tier web application deployed on AWS using a single AWS CDK Python stack (`ThreeTierStack`) in [`infra/`](infra/), a static Nginx frontend in [`frontend/`](frontend/), and a Node.js Express + PostgreSQL REST API in [`backend/`](backend/).

## Architecture

- **Frontend (`frontend/`)**: Static HTML/CSS/JS task board served by Nginx on port `80` (routed via ALB `/*`).
- **Backend (`backend/`)**: Express REST API on port `3000` exposing `/health`, `/api/health`, and `/api/items` CRUD endpoints backed by PostgreSQL (routed via ALB `/api/*`).
- **Infrastructure (`infra/`)**: Single `ThreeTierStack` provisioning VPC, RDS PostgreSQL, Secrets Manager secret, ECS Fargate cluster/services, Application Load Balancer, and security groups.

## Quick-Start Commands

From the `infra/` directory, activate the Python virtual environment and install dependencies:

```bash
cd infra
source .venv/bin/activate
pip install -r requirements.txt
```

Synthesize the CloudFormation template:

```bash
cdk synth ThreeTierStack
```

Bootstrap (first time per account/region) and deploy the stack, passing your ECR repository name and pushed backend image tag (e.g., commit SHA):

```bash
cdk bootstrap
cdk deploy ThreeTierStack \
  --parameters BackendRepoName=<your-ecr-repo> \
  --parameters BackendImageTag=<git-commit-sha>
```

## Secrets and Networking Isolation

Database credentials are automatically generated and stored in AWS Secrets Manager, then injected securely into the backend Fargate container at runtime via `ecs.Secret.fromSecretsManager()` without hardcoding secrets in code or templates. The VPC separates tiers across two Availability Zones: the internet-facing ALB sits in public subnets, the frontend and backend Fargate services run in private subnets behind a single NAT Gateway, and the RDS PostgreSQL instance runs in isolated private subnets with no public access. Security groups enforce least-privilege routing so the ALB accepts port 80 from `0.0.0.0/0`, ECS tasks accept traffic only from the ALB security group, and RDS accepts port 5432 only from the backend security group.

## CI/CD & Tests

- **GitHub Actions (`.github/workflows/deploy.yml`)**: On push to `main`, synthesizes `ThreeTierStack`, authenticates to AWS via OIDC (`AWS_ROLE_ARN`, `AWS_REGION`), and builds/pushes `./backend` to Amazon ECR (`ECR_REPOSITORY`) tagged with `$GITHUB_SHA`.
- **CDK Unit Tests**:

```bash
cd infra
pytest tests/unit
```
