# The solver's Python (engine/ai/python.mjs, EXPLAINER_PYTHON_SANDBOX=docker): only the libraries it may import.
#   docker build -t explainer-python:1 services/python-sandbox
ARG BASE=public.ecr.aws/docker/library/python:3.12-slim
FROM ${BASE}
RUN pip install --no-cache-dir sympy==1.13.3 numpy==2.1.3 && rm -rf /root/.cache
USER 65534:65534
WORKDIR /tmp
