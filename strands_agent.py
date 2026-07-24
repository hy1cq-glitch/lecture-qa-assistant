"""
课堂问答 AI Agent - 使用 AWS Strands Agents SDK + Amazon Bedrock
"""
import sys
import json
import os

os.environ.setdefault('AWS_REGION', os.environ.get('AWS_DEFAULT_REGION', 'us-west-2'))

try:
    from strands import Agent
    from strands.models.bedrock import BedrockModel

    model = BedrockModel(
        model_id="amazon.nova-lite-v1:0",
        region_name=os.environ.get('AWS_REGION', 'us-west-2')
    )

    agent = Agent(
        model=model,
        system_prompt="""你是一位专业、耐心的课堂助教。
用清晰简洁的中文回答学生问题。重点突出，条理清楚。回答控制在150字以内。"""
    )

    if __name__ == "__main__":
        question = sys.argv[1] if len(sys.argv) > 1 else "什么是机器学习？"
        result = agent(f"学生的问题是：{question}")
        print(json.dumps({"success": True, "answer": str(result)}, ensure_ascii=False))

except Exception as e:
    if __name__ == "__main__":
        print(json.dumps({"success": False, "error": str(e)}, ensure_ascii=False))
